import { useEffect, useRef, useState } from 'react';
import { maplibregl } from './maplibre';
import { type GeoJSONSource, type LayerSpecification, type Map as MlMap, type MapGeoJSONFeature } from 'maplibre-gl';
import type { Position } from '../../types';
import { unwrap } from '../../lib/geo';

export type MapInstance = MlMap;
export type FC = GeoJSON.FeatureCollection;

export const EMPTY: FC = { type: 'FeatureCollection', features: [] };

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const styleReady = (map: MapInstance) => {
  try {
    return !!map.getStyle()?.layers?.length;
  } catch {
    return false;
  }
};

/** True once the map's style has loaded (overlays can be added). */
export function useStyleReady(map: MapInstance | null): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!map) {
      setReady(false);
      return;
    }
    // isStyleLoaded() is also false while tiles load (e.g. during a camera flight) and 'load' fires only once per map,
    // so an overlay mounted mid-flight would wait forever: test for the style's layers instead.
    if (styleReady(map)) {
      setReady(true);
      return;
    }
    const on = () => {
      if (styleReady(map)) setReady(true);
    };
    map.on('style.load', on);
    map.on('load', on);
    map.on('idle', on);
    return () => {
      map.off('style.load', on);
      map.off('load', on);
      map.off('idle', on);
    };
  }, [map]);
  return ready;
}

const alive = (map: MapInstance) => {
  try {
    return !!map.getStyle();
  } catch {
    return false;
  }
};

/** A GeoJSON source plus its layers, owned by the calling component; `data` updates via setData. */
export function useGeoJson(map: MapInstance | null, ready: boolean, id: string, data: FC, layers: LayerSpecification[]) {
  const layersRef = useRef(layers);
  useEffect(() => {
    if (!map || !ready) return;
    const layers = layersRef.current;
    map.addSource(id, { type: 'geojson', data: EMPTY, lineMetrics: false });
    for (const l of layers) map.addLayer(l);
    return () => {
      if (!alive(map)) return;
      for (const l of layers) if (map.getLayer(l.id)) map.removeLayer(l.id);
      if (map.getSource(id)) map.removeSource(id);
    };
  }, [map, ready, id]);
  useEffect(() => {
    if (!map || !ready) return;
    (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
  }, [map, ready, id, data]);
}

/** Hover tooltip for features of the given layers. `html` returns trusted markup (escape user text). */
export function useHoverPopup(map: MapInstance | null, ready: boolean, layerIds: string[], html: (f: MapGeoJSONFeature) => string | null) {
  const htmlRef = useRef(html);
  useEffect(() => {
    htmlRef.current = html;
  });
  const key = layerIds.join('|');
  useEffect(() => {
    if (!map || !ready) return;
    const ids = key.split('|');
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'viq-popup', offset: 12, maxWidth: '280px' });
    const move = (e: maplibregl.MapLayerMouseEvent) => {
      const f = e.features?.[0];
      const content = f ? htmlRef.current(f) : null;
      if (!content) return;
      map.getCanvas().style.cursor = 'pointer';
      popup.setLngLat(e.lngLat).setHTML(content).addTo(map);
    };
    const leave = () => {
      map.getCanvas().style.cursor = '';
      popup.remove();
    };
    for (const id of ids) {
      map.on('mousemove', id, move);
      map.on('mouseleave', id, leave);
    }
    return () => {
      for (const id of ids) {
        map.off('mousemove', id, move);
        map.off('mouseleave', id, leave);
      }
      popup.remove();
    };
  }, [map, ready, key]);
}

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export { unwrap };

export const lineFeature = (coords: Position[], properties: Record<string, unknown> = {}): GeoJSON.Feature => ({
  type: 'Feature',
  properties,
  geometry: { type: 'LineString', coordinates: unwrap(coords) },
});

export const pointFeature = (p: Position, properties: Record<string, unknown> = {}): GeoJSON.Feature => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: [p[0], p[1]] },
});

export interface Padding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Fit the camera to coordinate lists (each list unwrapped on its own; antimeridian-safe). */
export function fitTo(map: MapInstance, lists: Position[][], padding: Padding, maxZoom = 8, animate = true) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const ref = lists.find((l) => l.length)?.[0]?.[0];
  for (const l of lists) {
    let u = unwrap(l);
    if (ref !== undefined && u.length) {
      const shift = Math.round((ref - u[0][0]) / 360) * 360;
      if (shift) u = u.map(([x, y]) => [x + shift, y]);
    }
    for (const [x, y] of u) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) return;
  if (maxX - minX < 0.02 && maxY - minY < 0.02) {
    map.easeTo({ center: [minX, minY], zoom: Math.min(maxZoom, 9), padding, duration: animate && !prefersReducedMotion() ? 900 : 0 });
    return;
  }
  map.fitBounds([[minX, minY], [maxX, maxY]], { padding, maxZoom, duration: animate && !prefersReducedMotion() ? 1200 : 0, essential: true });
}

/** Geodesic circle as a polygon ring (for drawing circle zones). */
export function circleRing(center: Position, radiusKm: number, steps = 72): Position[] {
  const R = 6371.0088;
  const [lon0, lat0] = [(center[0] * Math.PI) / 180, (center[1] * Math.PI) / 180];
  const d = radiusKm / R;
  const ring: Position[] = [];
  for (let i = 0; i <= steps; i++) {
    const brg = (2 * Math.PI * i) / steps;
    const lat = Math.asin(Math.sin(lat0) * Math.cos(d) + Math.cos(lat0) * Math.sin(d) * Math.cos(brg));
    const lon = lon0 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat0), Math.cos(d) - Math.sin(lat0) * Math.sin(lat));
    ring.push([(lon * 180) / Math.PI, (lat * 180) / Math.PI]);
  }
  return unwrap(ring);
}

/** Small chevron image used to show route direction. */
export function ensureArrowImage(map: MapInstance, id = 'route-arrow', color = '#e8fbff') {
  if (map.hasImage(id)) return;
  const s = 24;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  if (!g) return;
  g.strokeStyle = color;
  g.lineWidth = 3;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(8, 6);
  g.lineTo(16, 12);
  g.lineTo(8, 18);
  g.stroke();
  map.addImage(id, g.getImageData(0, 0, s, s), { pixelRatio: 2 });
}
