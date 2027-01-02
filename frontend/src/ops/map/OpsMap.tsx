import { useEffect, useMemo, useRef, useState } from 'react';
import { maplibregl } from '../../components/maps/maplibre';
import { webglAvailable } from '../../components/maps/style';
import {
  esc, fitTo, lineFeature, pointFeature, useGeoJson, useHoverPopup, useStyleReady, type FC, type MapInstance,
} from '../../components/maps/overlay';
import type { Position } from '../../types';
import type { PlanCandidate, SecurityArea } from '../api/types';
import { METRICS, securityBin, type MetricId } from '../lib/classify';
import { continuousSegments, labelPoints, nearLon } from '../lib/route';
import { buildDarkStyle } from './darkStyle';

export interface MapPoint {
  key: string;
  lon: number;
  lat: number;
  className: string;
  text?: string;
  title: string;
}

export interface MapLine {
  id: string;
  label: string;
  coordinates: Position[];
  strong: boolean;
  dashed?: boolean;
}

interface Props {
  label: string;
  /** Inside a scrolling page: the wheel scrolls the page, Ctrl or two fingers move the map. */
  embedded?: boolean;
  lines?: MapLine[];
  /** Drawn on top, coloured by segment. */
  focus?: PlanCandidate | null;
  metric?: MetricId;
  cursor?: Position | null;
  points?: MapPoint[];
  areas?: SecurityArea[];
  onLine?: (id: string) => void;
  onSegment?: (index: number) => void;
  /** The camera fits the content again when this changes. */
  fitKey: string;
}

const NO_LINES: MapLine[] = [];
const NO_POINTS: MapPoint[] = [];
const NO_AREAS: SecurityArea[] = [];

/** Every position in a GeoJSON geometry, one list per ring or line. */
function rings(g: GeoJSON.Geometry | null): Position[][] {
  if (!g) return [];
  switch (g.type) {
    case 'Point': return [[g.coordinates as Position]];
    case 'MultiPoint': case 'LineString': return [g.coordinates as Position[]];
    case 'MultiLineString': case 'Polygon': return g.coordinates as Position[][];
    case 'MultiPolygon': return (g.coordinates as Position[][][]).flat();
    default: return g.geometries.flatMap(rings);
  }
}

export default function OpsMap({
  label, embedded = false, lines = NO_LINES, focus = null, metric = 'risk', cursor = null, points = NO_POINTS, areas = NO_AREAS, onLine, onSegment, fitKey,
}: Props) {
  const el = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MapInstance | null>(null);
  const [supported] = useState(webglAvailable);
  const [offline, setOffline] = useState(false);
  const ready = useStyleReady(map);
  const cb = useRef({ onLine, onSegment });
  useEffect(() => {
    cb.current = { onLine, onSegment };
  });

  useEffect(() => {
    if (!el.current || !supported) return;
    const m = new maplibregl.Map({
      container: el.current, style: buildDarkStyle(), center: [55, 15], zoom: 1.3, minZoom: 0.5, maxZoom: 14,
      attributionControl: { compact: true }, cooperativeGestures: embedded, renderWorldCopies: true, fadeDuration: 100,
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'nautical' }), 'bottom-left');
    m.touchZoomRotate.disableRotation();
    m.dragRotate.disable();
    m.on('error', () => setOffline(true));
    m.on('sourcedata', (e) => { if (e.sourceId === 'omt' && e.tile) setOffline(false); });
    setMap(m);
    return () => {
      setMap(null);
      m.remove();
    };
  }, [embedded, supported]);

  // ------------------------------------------------ security areas
  const areaData = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: areas.map((a) => ({
      type: 'Feature', geometry: a.geometry,
      properties: { name: a.name, level: a.level, label: securityBin(a.level).label, source: a.source ?? 'Source not stated', approximate: a.approximate, color: securityBin(a.level).color },
    })),
  }), [areas]);
  useGeoJson(map, ready, 'ops-areas', areaData, [
    { id: 'ops-areas-fill', type: 'fill', source: 'ops-areas', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.14 } },
    { id: 'ops-areas-line', type: 'line', source: 'ops-areas', paint: { 'line-color': ['get', 'color'], 'line-width': 1.3, 'line-opacity': 0.85, 'line-dasharray': [4, 3] } },
    { id: 'ops-areas-point', type: 'circle', source: 'ops-areas', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': ['get', 'color'], 'circle-radius': 6, 'circle-stroke-color': '#071421', 'circle-stroke-width': 2 } },
  ]);
  useHoverPopup(map, ready, ['ops-areas-fill', 'ops-areas-point'], (f) => {
    const p = f.properties;
    return `<div class="viq-tip-title">${esc(String(p.name))}</div><div>Security: ${esc(String(p.label))}${p.approximate ? ' · approximate area' : ''}</div><div class="viq-tip-sub">${esc(String(p.source))}</div>`;
  });

  // -------------------------------------------------------- routes
  const lineData = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: lines.filter((l) => l.coordinates.length > 1).map((l) => lineFeature(l.coordinates, { id: l.id, label: l.label, strong: l.strong, dashed: !!l.dashed })),
  }), [lines]);
  useGeoJson(map, ready, 'ops-lines', lineData, [
    { id: 'ops-lines-casing', type: 'line', source: 'ops-lines', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#071421', 'line-width': 6, 'line-opacity': 0.7 } },
    {
      id: 'ops-lines-solid', type: 'line', source: 'ops-lines', filter: ['!', ['get', 'dashed']], layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['case', ['get', 'strong'], '#E8F0F6', '#8FA6B8'], 'line-width': ['case', ['get', 'strong'], 3.2, 1.8] },
    },
    { id: 'ops-lines-dashed', type: 'line', source: 'ops-lines', filter: ['get', 'dashed'], paint: { 'line-color': '#8FA6B8', 'line-width': 1.8, 'line-dasharray': [2, 2] } },
  ]);

  const segments = useMemo(() => focus?.segments ?? [], [focus]);
  const segmentLines = useMemo(() => continuousSegments(segments, focus?.coordinates[0]?.[0]), [segments, focus]);
  const segmentData = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: segments.map((s, i) => {
      const bin = METRICS[metric].bin(s);
      return { type: 'Feature', properties: { i, color: bin.color, width: bin.width }, geometry: { type: 'LineString', coordinates: segmentLines[i] } };
    }),
  }), [segments, segmentLines, metric]);
  useGeoJson(map, ready, 'ops-segments', segmentData, [
    { id: 'ops-segments-casing', type: 'line', source: 'ops-segments', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#071421', 'line-width': ['+', ['get', 'width'], 4] } },
    { id: 'ops-segments-line', type: 'line', source: 'ops-segments', layout: { 'line-join': 'round', 'line-cap': 'butt' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'] } },
    { id: 'ops-segments-hit', type: 'line', source: 'ops-segments', paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 22 } },
  ]);

  const labelData = useMemo<FC>(() => {
    const all = focus && !lines.some((l) => l.id === focus.id) ? [...lines, { id: focus.id, label: focus.label, coordinates: focus.coordinates, strong: true }] : lines;
    const named = all.filter((l) => l.coordinates.length > 1);
    const at = labelPoints(named.map((l) => l.coordinates));
    return {
      type: 'FeatureCollection',
      features: named.flatMap((l, i) => [lineFeature(l.coordinates, { id: l.id }), pointFeature(at[i]!, { id: l.id, label: l.label })]),
    };
  }, [lines, focus]);
  useGeoJson(map, ready, 'ops-labels', labelData, [
    { id: 'ops-labels-hit', type: 'line', source: 'ops-labels', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 16 } },
    {
      id: 'ops-labels-text', type: 'symbol', source: 'ops-labels', filter: ['==', ['geometry-type'], 'Point'],
      layout: {
        'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-max-width': 12,
        'text-variable-anchor': ['bottom', 'top', 'right', 'left'], 'text-radial-offset': 0.9, 'text-justify': 'auto',
      },
      paint: { 'text-color': '#E8F0F6', 'text-halo-color': '#071421', 'text-halo-width': 2 },
    },
  ]);

  useEffect(() => {
    if (!map || !ready) return;
    const hover = (e: maplibregl.MapLayerMouseEvent) => {
      const i = e.features?.[0]?.properties.i;
      if (typeof i === 'number') cb.current.onSegment?.(i);
    };
    const click = (e: maplibregl.MapLayerMouseEvent) => {
      const line = e.features?.[0]?.properties.id;
      if (typeof line === 'string') cb.current.onLine?.(line);
    };
    map.on('mousemove', 'ops-segments-hit', hover);
    map.on('click', 'ops-segments-hit', hover);
    map.on('click', 'ops-labels-hit', click);
    return () => {
      map.off('mousemove', 'ops-segments-hit', hover);
      map.off('click', 'ops-segments-hit', hover);
      map.off('click', 'ops-labels-hit', click);
    };
  }, [map, ready]);

  // ------------------------------------------------------- markers
  const refLine = focus?.coordinates ?? lines[0]?.coordinates;
  const marks = useMemo(() => {
    // Put each marker on the same copy of the world as the drawn route.
    const drawn = refLine?.length ? (lineFeature(refLine).geometry as GeoJSON.LineString).coordinates : null;
    return points.map((p) => {
      if (!drawn) return p;
      let best = drawn[0];
      let d = Infinity;
      for (const c of drawn) {
        const x = (nearLon(p.lon, c[0]) - c[0]) ** 2 + (p.lat - c[1]) ** 2;
        if (x < d) { d = x; best = c; }
      }
      return { ...p, lon: nearLon(p.lon, best[0]) };
    });
  }, [points, refLine]);
  useEffect(() => {
    if (!map) return;
    const added = marks.map((p) => {
      const node = document.createElement('div');
      node.className = p.className;
      node.textContent = p.text ?? '';
      node.title = p.title;
      node.setAttribute('role', 'img');
      node.setAttribute('aria-label', p.title);
      return new maplibregl.Marker({ element: node }).setLngLat([p.lon, p.lat]).addTo(map);
    });
    return () => added.forEach((m) => m.remove());
  }, [map, marks]);

  const cursorMarker = useRef<maplibregl.Marker | null>(null);
  useEffect(() => {
    if (!map || !cursor) {
      cursorMarker.current?.remove();
      cursorMarker.current = null;
      return;
    }
    if (!cursorMarker.current) {
      const node = document.createElement('div');
      node.className = 'ops-cursor';
      node.style.pointerEvents = 'none';
      cursorMarker.current = new maplibregl.Marker({ element: node }).setLngLat(cursor).addTo(map);
    } else cursorMarker.current.setLngLat(cursor);
  }, [map, cursor]);

  // -------------------------------------------------------- camera
  const content = useRef<Position[][]>([]);
  useEffect(() => {
    const routes = [...lines.map((l) => l.coordinates), ...(focus ? [focus.coordinates] : [])].filter((l) => l.length);
    const own = points.map((p): Position[] => [[p.lon, p.lat]]);
    content.current = routes.length || own.length ? [...routes, ...own] : areas.flatMap((a) => rings(a.geometry));
  });
  const first = useRef(true);
  useEffect(() => {
    if (!map || !ready || !content.current.length) return;
    const small = map.getContainer().clientWidth < 500;
    fitTo(map, content.current, small ? { top: 40, bottom: 40, left: 30, right: 44 } : { top: 60, bottom: 60, left: 70, right: 70 }, 7, !first.current);
    first.current = false;
  }, [map, ready, fitKey]);

  if (!supported) {
    return <div className="flex h-full items-center justify-center p-6 text-center text-muted">The map needs WebGL, which is off in this browser. All figures are also in the tables.</div>;
  }
  return (
    <>
      <div ref={el} className="absolute inset-0" role="region" aria-label={label} />
      {offline && <p role="status" className="absolute left-2 top-2 z-10 rounded-md bg-panel px-2.5 py-1.5 text-xs text-muted">Base map not fully loaded. Routes are still shown.</p>}
    </>
  );
}
