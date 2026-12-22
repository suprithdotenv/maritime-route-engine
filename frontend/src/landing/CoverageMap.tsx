import { useEffect, useRef } from 'react';
import { maplibregl } from '../components/maps/maplibre';
import { buildStyle } from '../components/maps/style';
import { esc, unwrap, type FC } from '../components/maps/overlay';
import type { MetaPassage } from '../types';

export interface MapPort { name: string; country: string; lon: number; lat: number; region: string; harbor_size?: string | null }
import { SHOWCASE } from './showcase';

interface Props {
  ports: MapPort[];
  passages: MetaPassage[];
  onFailed: () => void;
}

/** Flat chart of the live port catalogue and the corridors the engine models (from GET /api/v1/meta). */
export default function CoverageMap({ ports, passages, onFailed }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const failed = useRef(onFailed);
  useEffect(() => {
    failed.current = onFailed;
  });

  useEffect(() => {
    if (!el.current) return;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: el.current,
        style: buildStyle('chart', 'mercator'),
        center: [40, 22],
        zoom: window.innerWidth < 640 ? 0.3 : 1.15,
        minZoom: 0.3,
        maxZoom: 7,
        attributionControl: { compact: true },
        cooperativeGestures: true,
        dragRotate: false,
      });
    } catch {
      failed.current();
      return;
    }
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('load', () => {
      const routes: FC = {
        type: 'FeatureCollection',
        features: SHOWCASE.routes.map((r) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: unwrap(r.coordinates) } })),
      };
      map.addSource('routes', { type: 'geojson', data: routes });
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0E6E9E', 'line-width': 1.4, 'line-opacity': 0.55 } });

      const corridors: FC = {
        type: 'FeatureCollection',
        features: passages.filter((p) => p.bbox).map((p) => ({
          type: 'Feature',
          properties: { name: p.name, supported: p.supported, note: p.note ?? '' },
          geometry: { type: 'Point', coordinates: [(p.bbox![0] + p.bbox![2]) / 2, (p.bbox![1] + p.bbox![3]) / 2] },
        })),
      };
      map.addSource('corridors', { type: 'geojson', data: corridors });
      map.addLayer({
        id: 'corridors', type: 'circle', source: 'corridors',
        paint: {
          'circle-radius': 10, 'circle-color': ['case', ['get', 'supported'], 'rgba(185,229,218,0.55)', 'rgba(154,169,180,0.18)'],
          'circle-stroke-color': ['case', ['get', 'supported'], '#1E8A66', '#9AA9B4'], 'circle-stroke-width': 1.8,
        },
      });

      const pts: FC = {
        type: 'FeatureCollection',
        features: ports.map((p) => ({ type: 'Feature', properties: { name: p.name, country: p.country, region: p.region, big: p.harbor_size === 'Large' || p.harbor_size === 'Medium' }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })),
      };
      map.addSource('ports', { type: 'geojson', data: pts });
      map.addLayer({ id: 'ports', type: 'circle', source: 'ports', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 0.3, ['case', ['get', 'big'], 3, 1.8], 5, ['case', ['get', 'big'], 6, 3.5]], 'circle-color': '#2587B8', 'circle-opacity': ['case', ['get', 'big'], 0.95, 0.55], 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': ['case', ['get', 'big'], 1, 0.4] } });

      const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'viq-popup', offset: 10 });
      const show = (html: (p: Record<string, unknown>) => string) => (e: maplibregl.MapLayerMouseEvent) => {
        const f = e.features?.[0];
        if (!f) return;
        map.getCanvas().style.cursor = 'pointer';
        popup.setLngLat(e.lngLat).setHTML(html(f.properties)).addTo(map);
      };
      const hide = () => {
        map.getCanvas().style.cursor = '';
        popup.remove();
      };
      map.on('mousemove', 'ports', show((p) => `<div class="viq-tip-title">${esc(String(p.name))}</div><div class="viq-tip-sub">${esc(String(p.country))} · ${esc(String(p.region))}</div>`));
      map.on('mousemove', 'corridors', show((p) => `<div class="viq-tip-title">${esc(String(p.name))}</div><div class="viq-tip-sub">${p.supported ? 'Modelled corridor' : `Not modelled${p.note ? ': ' + esc(String(p.note)) : ''}`}</div>`));
      map.on('mouseleave', 'ports', hide);
      map.on('mouseleave', 'corridors', hide);
    });
    return () => map.remove();
  }, [ports, passages]);

  return <div ref={el} className="absolute inset-0" role="img" aria-label="Map of the catalogue ports and the canal and strait corridors VoyageIQ models" />;
}
