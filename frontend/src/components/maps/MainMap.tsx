import React, { useEffect, useRef } from 'react';
import { maplibregl } from './maplibre';
import { applyBasemap, buildStyle, type BasemapId } from './style';
import { round4, wrapLon } from '../../lib/geo';
import type { LonLat } from '../../types';
import type { MapInstance } from './overlay';

export type ProjectionId = 'globe' | 'mercator';

interface Props {
  basemap: BasemapId;
  projection: ProjectionId;
  onReady: (map: MapInstance | null) => void;
  /** Plain map clicks (not on an interactive feature layer). */
  onClick: (c: LonLat) => void;
  onDoubleClick: () => void;
  /** Layers whose features consume clicks (ports, routes) — they have their own handlers. */
  featureLayers: string[];
  crosshair: boolean;
  disableDoubleClickZoom: boolean;
  onError?: (message: string) => void;
}

/** Full-screen MapLibre map (globe projection at low zoom). Overlays are separate components given the map. */
export const MainMap: React.FC<Props> = ({ basemap, projection, onReady, onClick, onDoubleClick, featureLayers, crosshair, disableDoubleClickZoom, onError }) => {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const cb = useRef({ onClick, onDoubleClick, featureLayers, onError });
  useEffect(() => {
    cb.current = { onClick, onDoubleClick, featureLayers, onError };
  });

  useEffect(() => {
    if (!el.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: el.current,
      style: buildStyle(basemap, projection),
      center: [55, 20],
      zoom: window.innerWidth < 640 ? 1.2 : 1.9,
      minZoom: 0.8,
      maxZoom: 18,
      attributionControl: { compact: true },
      maxPitch: 60,
      renderWorldCopies: true,
      fadeDuration: 150,
    });
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: 'nautical' }), 'bottom-right');
    map.touchZoomRotate.disableRotation();
    map.on('click', (e) => {
      const layers = cb.current.featureLayers.filter((id) => map.getLayer(id));
      if (layers.length && map.queryRenderedFeatures(e.point, { layers }).length) return;
      cb.current.onClick({ lon: round4(wrapLon(e.lngLat.lng)), lat: round4(e.lngLat.lat) });
    });
    map.on('dblclick', () => cb.current.onDoubleClick());
    let reported = false;
    map.on('error', (e) => {
      // Tile/network errors are expected offline; report once so the UI can say the basemap is unavailable.
      if (!reported && cb.current.onError) {
        reported = true;
        cb.current.onError(e.error?.message ?? 'Map data could not be loaded');
      }
    });
    mapRef.current = map;
    if (import.meta.env.DEV) (window as unknown as { __plannerMap?: maplibregl.Map }).__plannerMap = map;
    onReady(map);
    return () => {
      onReady(null);
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => applyBasemap(map, basemap);
    // isStyleLoaded() is false while tiles load (e.g. mid-flight) and 'load' fires only once, so test for the layers.
    if (map.getLayer('background')) apply();
    else map.once('style.load', apply);
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => map.setProjection({ type: projection });
    if (map.getLayer('background')) apply();
    else map.once('style.load', apply);
  }, [projection]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = crosshair ? 'crosshair' : '';
    if (disableDoubleClickZoom) map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
  }, [crosshair, disableDoubleClickZoom]);

  return <div ref={el} className="absolute inset-0 z-0 bg-abyss" role="application" aria-label="Interactive map" />;
};
