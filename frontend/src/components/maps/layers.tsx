import { useEffect, useMemo, useRef, useState } from 'react';
import { maplibregl } from './maplibre';
import type { LayerSpecification, GeoJSONSource } from 'maplibre-gl';
import type { Candidate, Endpoint, LonLat, Position, SnapInfo, ZoneDraft, ZoneOut } from '../../types';
import type { PortIndexEntry } from '../../services/api';
import { CATEGORY_COLOR, categoryLabel } from '../../lib/ports';
import {
  EMPTY, circleRing, ensureArrowImage, esc, lineFeature, pointFeature, prefersReducedMotion, unwrap, useGeoJson, useHoverPopup, useStyleReady,
  type FC, type MapInstance,
} from './overlay';

/** Layers the main map treats as clickable features (a click on them is not a plain map click). */
export const PORT_HIT = 'ports-hit';
export const ROUTE_HIT = 'routes-hit';

const C = {
  route: '#0E6E9E',
  routeCasing: '#FFFFFF',
  alt: '#6F93AB',
  prev: '#9AAFBD',
  zone: '#D64A3A',
  zoneOff: '#9AA9B4',
  port: '#2587B8',
};

// ------------------------------------------------------------------ ports
const CAT_COLOR_EXPR = ['match', ['get', 'category'], ...Object.entries(CATEGORY_COLOR).flat(), '#7F93A0'] as unknown as maplibregl.ExpressionSpecification;
const SIZE_RANK_EXPR = ['match', ['get', 'size'], 'Large', 0, 'Medium', 1, 'Small', 2, 3] as unknown as maplibregl.ExpressionSpecification;

/**
 * Every catalogue port, clustered at low zoom (clusters expand on click) and coloured by category when expanded.
 * Labels appear from zoom 5, larger harbours first, so the map never shows hundreds of overlapping names.
 */
export function PortsLayer({ map, ports, selectedId, onClick }: {
  map: MapInstance | null; ports: PortIndexEntry[]; selectedId: string | null; onClick: (id: string) => void;
}) {
  const ready = useStyleReady(map);
  const cb = useRef(onClick);
  useEffect(() => {
    cb.current = onClick;
  });
  const data = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: ports.map((p) => pointFeature([p.lon, p.lat], { id: p.id, name: p.name, country: p.country, category: p.category ?? 'seaport', size: p.harbor_size ?? '' })),
  }), [ports]);

  useEffect(() => {
    if (!map || !ready) return;
    map.addSource('ports', { type: 'geojson', data: EMPTY, cluster: true, clusterRadius: 46, clusterMaxZoom: 6 });
    const layers: LayerSpecification[] = [
      {
        id: 'ports-cluster', type: 'circle', source: 'ports', filter: ['has', 'point_count'],
        paint: {
          'circle-color': ['step', ['get', 'point_count'], '#7CC9E8', 25, '#3B97C4', 100, '#2587B8'],
          'circle-radius': ['step', ['get', 'point_count'], 13, 25, 17, 100, 22],
          'circle-stroke-color': 'rgba(255,255,255,0.95)', 'circle-stroke-width': 2.5, 'circle-opacity': 0.92,
        },
      },
      {
        id: 'ports-cluster-count', type: 'symbol', source: 'ports', filter: ['has', 'point_count'],
        layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-allow-overlap': true },
        paint: { 'text-color': '#FFFFFF' },
      },
      {
        id: 'ports-dot', type: 'circle', source: 'ports', filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, ['match', ['get', 'size'], 'Large', 5.5, 'Medium', 4.5, 3.5], 12, ['match', ['get', 'size'], 'Large', 8, 'Medium', 7, 6]],
          'circle-color': CAT_COLOR_EXPR,
          'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 1.6,
        },
      },
      {
        id: 'ports-selected', type: 'circle', source: 'ports', filter: ['==', ['get', 'id'], ''],
        paint: { 'circle-radius': 13, 'circle-color': 'rgba(37,135,184,0.15)', 'circle-stroke-color': '#173B50', 'circle-stroke-width': 2.5 },
      },
      {
        id: 'ports-label', type: 'symbol', source: 'ports', minzoom: 5, filter: ['!', ['has', 'point_count']],
        layout: {
          'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11.5, 'text-offset': [0, 1.1],
          'text-anchor': 'top', 'text-optional': true, 'text-max-width': 9, 'symbol-sort-key': SIZE_RANK_EXPR,
        },
        paint: { 'text-color': '#173B50', 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 1.4 },
      },
      { id: PORT_HIT, type: 'circle', source: 'ports', filter: ['!', ['has', 'point_count']], paint: { 'circle-radius': 12, 'circle-opacity': 0 } },
    ];
    for (const l of layers) map.addLayer(l);
    const clickPort = (e: maplibregl.MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties.id;
      if (id) cb.current(String(id));
    };
    const clickCluster = async (e: maplibregl.MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f) return;
      const src = map.getSource('ports') as GeoJSONSource | undefined;
      const zoom = await src?.getClusterExpansionZoom(Number(f.properties.cluster_id));
      if (zoom !== undefined) map.easeTo({ center: (f.geometry as GeoJSON.Point).coordinates as [number, number], zoom: zoom + 0.3, duration: prefersReducedMotion() ? 0 : 700 });
    };
    const cursor = (c: string) => () => { map.getCanvas().style.cursor = c; };
    map.on('click', PORT_HIT, clickPort);
    map.on('click', 'ports-cluster', clickCluster);
    map.on('mouseenter', 'ports-cluster', cursor('pointer'));
    map.on('mouseleave', 'ports-cluster', cursor(''));
    return () => {
      map.off('click', PORT_HIT, clickPort);
      map.off('click', 'ports-cluster', clickCluster);
      if (!map.getStyle()) return;
      for (const l of layers) if (map.getLayer(l.id)) map.removeLayer(l.id);
      if (map.getSource('ports')) map.removeSource('ports');
    };
  }, [map, ready]);
  useEffect(() => {
    if (!map || !ready) return;
    (map.getSource('ports') as GeoJSONSource | undefined)?.setData(data);
  }, [map, ready, data]);
  useEffect(() => {
    if (!map || !ready || !map.getLayer('ports-selected')) return;
    map.setFilter('ports-selected', ['==', ['get', 'id'], selectedId ?? '']);
  }, [map, ready, selectedId]);
  useHoverPopup(map, ready, [PORT_HIT, 'ports-cluster'], (f) => f.properties.cluster
    ? `<div class="viq-tip-sub">${Number(f.properties.point_count).toLocaleString()} ports · click to expand</div>`
    : `<div class="viq-tip-title">${esc(String(f.properties.name))}</div><div class="viq-tip-sub">${esc(String(f.properties.country))} · ${esc(categoryLabel(String(f.properties.category)))}</div>`);
  return null;
}

// ----------------------------------------------------------------- routes
/** Candidates: selected route bright with casing and direction chevrons (drawn progressively); alternatives muted. */
export function RoutesLayer({ map, candidates, selectedId, onSelect, previous, interactive }: {
  map: MapInstance | null; candidates: Candidate[]; selectedId: string | null; onSelect: (id: string) => void;
  previous: Position[] | null; interactive: boolean;
}) {
  const ready = useStyleReady(map);
  const cb = useRef(onSelect);
  const inter = useRef(interactive);
  useEffect(() => {
    cb.current = onSelect;
    inter.current = interactive;
  });
  useEffect(() => {
    if (map && ready) ensureArrowImage(map);
  }, [map, ready]);

  const selected = candidates.find((c) => c.id === selectedId) ?? null;
  // Progressive reveal of the selected route when it changes (skipped for reduced motion).
  const [reveal, setReveal] = useState(1);
  const selKey = selected ? `${selected.id}:${selected.coordinates.length}` : '';
  useEffect(() => {
    if (!selKey || prefersReducedMotion()) {
      setReveal(1);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const dur = 1100;
    const tick = (now: number) => {
      const f = Math.min(1, (now - t0) / dur);
      setReveal(1 - (1 - f) ** 3);
      if (f < 1) raf = requestAnimationFrame(tick);
    };
    setReveal(0.02);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [selKey]);

  const alts = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: candidates.filter((c) => c.id !== selectedId).map((c) => lineFeature(c.coordinates, { id: c.id, label: c.label, nm: c.distance_nm })),
  }), [candidates, selectedId]);
  const sel = useMemo<FC>(() => {
    if (!selected) return EMPTY;
    const n = Math.max(2, Math.ceil(selected.coordinates.length * reveal));
    return { type: 'FeatureCollection', features: [lineFeature(selected.coordinates.slice(0, n), { id: selected.id, label: selected.label, nm: selected.distance_nm })] };
  }, [selected, reveal]);
  const hit = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: candidates.map((c) => lineFeature(c.coordinates, { id: c.id, label: c.label, nm: c.distance_nm, selected: c.id === selectedId })),
  }), [candidates, selectedId]);
  const prev = useMemo<FC>(() => (previous && previous.length > 1 ? { type: 'FeatureCollection', features: [lineFeature(previous)] } : EMPTY), [previous]);

  useGeoJson(map, ready, 'route-prev', prev, [{
    id: 'route-prev', type: 'line', source: 'route-prev', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': C.prev, 'line-width': 2.5, 'line-dasharray': [0.5, 2.5], 'line-opacity': 0.9 },
  }]);
  useGeoJson(map, ready, 'route-alts', alts, [
    { id: 'route-alts-casing', type: 'line', source: 'route-alts', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': C.routeCasing, 'line-width': 6, 'line-opacity': 0.8 } },
    { id: 'route-alts', type: 'line', source: 'route-alts', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': C.alt, 'line-width': 3 } },
  ]);
  useGeoJson(map, ready, 'route-sel', sel, [
    { id: 'route-sel-glow', type: 'line', source: 'route-sel', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': C.route, 'line-width': 14, 'line-opacity': 0.14, 'line-blur': 6 } },
    { id: 'route-sel-casing', type: 'line', source: 'route-sel', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': C.routeCasing, 'line-width': 7 } },
    { id: 'route-sel', type: 'line', source: 'route-sel', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': C.route, 'line-width': 3.5 } },
    {
      id: 'route-sel-arrows', type: 'symbol', source: 'route-sel',
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': 'route-arrow', 'icon-size': 0.9, 'icon-allow-overlap': true, 'icon-rotation-alignment': 'map' },
      paint: { 'icon-opacity': 0.85 },
    },
  ]);
  useGeoJson(map, ready, 'route-hit', hit, [
    { id: ROUTE_HIT, type: 'line', source: 'route-hit', paint: { 'line-width': 16, 'line-opacity': 0 } },
  ]);
  useHoverPopup(map, ready, [ROUTE_HIT], (f) =>
    inter.current || f.properties.selected
      ? `<div class="viq-tip-title">${esc(String(f.properties.label))}</div><div class="viq-tip-sub">${Number(f.properties.nm).toLocaleString()} nm${f.properties.selected ? ' · selected' : ' · click to select'}</div>`
      : null);
  useEffect(() => {
    if (!map || !ready) return;
    const h = (e: maplibregl.MapLayerMouseEvent) => {
      if (!inter.current) return;
      const id = e.features?.[0]?.properties.id;
      if (id) cb.current(String(id));
    };
    map.on('click', ROUTE_HIT, h);
    return () => {
      map.off('click', ROUTE_HIT, h);
    };
  }, [map, ready]);
  return null;
}

// --------------------------------------------------------------- snapping
export function SnapLayer({ map, snapping }: { map: MapInstance | null; snapping: SnapInfo[] }) {
  const ready = useStyleReady(map);
  const data = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: snapping.flatMap((s) => [
      ...(s.distance_km > 0.01 ? [lineFeature([s.input, s.snapped], { kind: 'link' })] : []),
      pointFeature(s.snapped, { kind: 'snap', text: `Snapped ${s.role} to navigable water: moved ${s.distance_km.toFixed(2)} km` }),
    ]),
  }), [snapping]);
  useGeoJson(map, ready, 'snaps', data, [
    { id: 'snap-link', type: 'line', source: 'snaps', filter: ['==', ['get', 'kind'], 'link'], paint: { 'line-color': '#5F7686', 'line-width': 1.5, 'line-dasharray': [2, 2] } },
    {
      id: 'snap-pt', type: 'circle', source: 'snaps', filter: ['==', ['get', 'kind'], 'snap'],
      paint: { 'circle-radius': 4, 'circle-color': '#FFFFFF', 'circle-stroke-color': '#173B50', 'circle-stroke-width': 1.8 },
    },
  ]);
  useHoverPopup(map, ready, ['snap-pt'], (f) => `<div class="viq-tip-sub">${esc(String(f.properties.text))}</div>`);
  return null;
}

// -------------------------------------------------------------- endpoints
function useMarkers(map: MapInstance | null, specs: { key: string; lngLat: [number, number]; el: () => HTMLElement; title: string }[]) {
  const key = specs.map((s) => `${s.key}@${s.lngLat.join(',')}`).join('|');
  const specsRef = useRef(specs);
  useEffect(() => {
    specsRef.current = specs;
  });
  useEffect(() => {
    if (!map) return;
    const markers = specsRef.current.map((s) => {
      const el = s.el();
      el.title = s.title;
      el.setAttribute('aria-label', s.title);
      return new maplibregl.Marker({ element: el }).setLngLat(s.lngLat).addTo(map);
    });
    return () => markers.forEach((m) => m.remove());
  }, [map, key]);
}

const markerEl = (cls: string, text = '') => () => {
  const el = document.createElement('div');
  el.className = cls;
  if (text) el.textContent = text;
  return el;
};

export function EndpointsLayer({ map, origin, destination, stops }: { map: MapInstance | null; origin: Endpoint | null; destination: Endpoint | null; stops: Endpoint[] }) {
  const specs = [
    ...(origin ? [{ key: 'o', lngLat: [origin.lon, origin.lat] as [number, number], el: markerEl('viq-marker viq-marker-origin', 'A'), title: `Origin: ${origin.label}` }] : []),
    ...stops.map((s, i) => ({ key: `s${i}`, lngLat: [s.lon, s.lat] as [number, number], el: markerEl('viq-marker viq-marker-stop', String(i + 1)), title: `Stop ${i + 1}: ${s.label}` })),
    ...(destination ? [{ key: 'd', lngLat: [destination.lon, destination.lat] as [number, number], el: markerEl('viq-marker viq-marker-dest', 'B'), title: `Destination: ${destination.label}` }] : []),
  ];
  useMarkers(map, specs);
  return null;
}

export function PositionLayer({ map, position }: { map: MapInstance | null; position: LonLat | null }) {
  useMarkers(map, position ? [{ key: 'pos', lngLat: [position.lon, position.lat], el: markerEl('viq-marker-position'), title: 'Current position (reroute from here)' }] : []);
  return null;
}

// ------------------------------------------------------------------ zones
export function ZonesLayer({ map, zones }: { map: MapInstance | null; zones: ZoneOut[] }) {
  const ready = useStyleReady(map);
  const data = useMemo<FC>(() => ({
    type: 'FeatureCollection',
    features: zones.map((z) => ({
      type: 'Feature',
      properties: {
        name: z.name, live: z.effective_now, buffer: z.buffer_km,
        status: z.effective_now ? 'In force' : z.active ? 'Active, outside its validity window' : 'Inactive',
      },
      geometry: z.geometry as unknown as GeoJSON.Geometry,
    })),
  }), [zones]);
  useGeoJson(map, ready, 'zones', data, [
    { id: 'zones-fill', type: 'fill', source: 'zones', paint: { 'fill-color': ['case', ['get', 'live'], C.zone, C.zoneOff], 'fill-opacity': ['case', ['get', 'live'], 0.16, 0.06] } },
    {
      id: 'zones-line', type: 'line', source: 'zones',
      paint: { 'line-color': ['case', ['get', 'live'], C.zone, C.zoneOff], 'line-width': ['case', ['get', 'live'], 1.8, 1.2], 'line-dasharray': ['case', ['get', 'live'], ['literal', [1, 0]], ['literal', [3, 3]]] },
    },
  ]);
  useHoverPopup(map, ready, ['zones-fill'], (f) =>
    `<div class="viq-tip-title">${esc(String(f.properties.name))}</div><div class="viq-tip-sub">Exclusion zone · ${esc(String(f.properties.status))} · buffer ${f.properties.buffer} km</div>`);
  return null;
}

export function DraftLayer({ map, draft }: { map: MapInstance | null; draft: ZoneDraft | null }) {
  const ready = useStyleReady(map);
  const data = useMemo<FC>(() => {
    if (!draft) return EMPTY;
    const feats: GeoJSON.Feature[] = [];
    if (draft.kind === 'polygon') {
      const v = unwrap(draft.vertices);
      if (v.length >= 2) {
        feats.push(draft.closed
          ? { type: 'Feature', properties: { kind: 'shape' }, geometry: { type: 'Polygon', coordinates: [[...v, v[0]]] } }
          : { type: 'Feature', properties: { kind: 'shape' }, geometry: { type: 'LineString', coordinates: v } });
      }
      v.forEach((p) => feats.push(pointFeature(p, { kind: 'vertex' })));
    } else if (draft.center) {
      if (draft.radiusKm > 0) feats.push({ type: 'Feature', properties: { kind: 'shape' }, geometry: { type: 'Polygon', coordinates: [circleRing(draft.center, draft.radiusKm)] } });
      feats.push(pointFeature(draft.center, { kind: 'vertex' }));
    }
    return { type: 'FeatureCollection', features: feats };
  }, [draft]);
  useGeoJson(map, ready, 'draft', data, [
    { id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': C.zone, 'fill-opacity': 0.14 } },
    { id: 'draft-line', type: 'line', source: 'draft', filter: ['==', ['get', 'kind'], 'shape'], paint: { 'line-color': C.zone, 'line-width': 2, 'line-dasharray': [3, 2] } },
    { id: 'draft-vertex', type: 'circle', source: 'draft', filter: ['==', ['get', 'kind'], 'vertex'], paint: { 'circle-radius': 4.5, 'circle-color': C.zone, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
  ]);
  return null;
}
