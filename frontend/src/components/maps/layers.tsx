import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import type { Candidate, Endpoint, LonLat, Port, Position, SnapInfo, ZoneDraft, ZoneOut } from '../../types';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const toLatLng = (p: Position): [number, number] => [p[1], p[0]];

/** Break lines crossing the antimeridian to prevent wrap-around lines. */
export function splitAntimeridian(pts: Position[]): Position[][] {
  if (pts.length === 0) return [];
  const segments: Position[][] = [];
  let cur: Position[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (Math.abs(pts[i][0] - pts[i - 1][0]) > 180) {
      segments.push(cur);
      cur = [pts[i]];
    } else cur.push(pts[i]);
  }
  if (cur.length) segments.push(cur);
  return segments;
}

/** A layer group attached to `map` for the lifetime of the calling component. */
function useGroup(map: L.Map | null, pane?: string): L.LayerGroup | null {
  const [g, setG] = useState<L.LayerGroup | null>(null);
  useEffect(() => {
    if (!map) return;
    const group = L.layerGroup([], pane ? { pane } : undefined).addTo(map);
    setG(group);
    return () => {
      group.remove();
      setG(null);
    };
  }, [map, pane]);
  return g;
}

export const PIN_SVG = (fill: string, inner = '#fff', size = 27) =>
  `<svg width="${size}" height="${Math.round(size * 1.6)}" viewBox="0 0 27 43" xmlns="http://www.w3.org/2000/svg"><path d="M13.5 0C6 0 0 6 0 13.5 0 23.6 13.5 43 13.5 43S27 23.6 27 13.5C27 6 21 0 13.5 0z" fill="${fill}" stroke="rgba(0,0,0,.25)" stroke-width="1"/><circle cx="13.5" cy="13.5" r="5" fill="${inner}"/></svg>`;

const pinIcon = (fill: string, inner: string, selected: boolean) =>
  L.divIcon({
    className: '',
    html: `<div class="g-pin" style="${selected ? 'transform:scale(1.25);transform-origin:50% 100%' : ''}">${PIN_SVG(fill, inner)}</div>`,
    iconSize: [27, 43],
    iconAnchor: [13.5, 43],
    tooltipAnchor: [0, -38],
  });

/** Catalogue ports as Google-style place pins. */
export function PortsLayer({ map, ports, selectedId, onClick }: { map: L.Map | null; ports: Port[]; selectedId: string | null; onClick: (p: Port) => void }) {
  const g = useGroup(map);
  const cb = useRef(onClick);
  useEffect(() => {
    cb.current = onClick;
  });
  useEffect(() => {
    if (!g) return;
    g.clearLayers();
    ports.forEach((p) => {
      const sel = p.id === selectedId;
      const m = L.marker([p.lat, p.lon], { icon: pinIcon(sel ? '#c5221f' : '#ea4335', sel ? '#fff' : '#a50e0e', sel), zIndexOffset: sel ? 1000 : 0, riseOnHover: true })
        .bindTooltip(`<strong>${esc(p.name)}</strong><br/><span style="color:#5f6368">${esc(p.country)}</span>`, { direction: 'top' });
      m.on('click', () => cb.current(p));
      g.addLayer(m);
    });
  }, [g, ports, selectedId]);
  return null;
}

/** Candidate routes: selected bold blue with outline; alternatives grey and clickable. */
export function RoutesLayer({ map, candidates, selectedId, onSelect, previous, interactive }: {
  map: L.Map | null; candidates: Candidate[]; selectedId: string | null; onSelect: (id: string) => void;
  previous: Position[] | null; interactive: boolean;
}) {
  const g = useGroup(map);
  const cb = useRef(onSelect);
  const inter = useRef(interactive);
  useEffect(() => {
    cb.current = onSelect;
    inter.current = interactive;
  });
  useEffect(() => {
    if (!g) return;
    g.clearLayers();
    if (previous && previous.length > 1) {
      splitAntimeridian(previous).forEach((seg) =>
        g.addLayer(L.polyline(seg.map(toLatLng), { color: '#5f6368', weight: 4, dashArray: '1 9', lineCap: 'round', opacity: 0.9, interactive: false })),
      );
    }
    const order = [...candidates].sort((a, b) => Number(a.id === selectedId) - Number(b.id === selectedId));
    order.forEach((c) => {
      const sel = c.id === selectedId;
      splitAntimeridian(c.coordinates).forEach((seg) => {
        const ll = seg.map(toLatLng);
        g.addLayer(L.polyline(ll, { color: sel ? '#185abc' : '#8f9aa6', weight: sel ? 9 : 8, opacity: 1, interactive: false, lineJoin: 'round' }));
        const line = L.polyline(ll, { color: sel ? '#1a73e8' : '#bcc5ce', weight: sel ? 6 : 5, opacity: 1, lineJoin: 'round' }).bindTooltip(
          `${esc(c.label)} · ${c.distance_nm.toLocaleString()} nm`,
          { sticky: true },
        );
        line.on('click', (e) => {
          if (!inter.current) return;
          L.DomEvent.stopPropagation(e);
          cb.current(c.id);
        });
        g.addLayer(line);
      });
    });
  }, [g, candidates, selectedId, previous]);
  return null;
}

/** Snapped route ends: input → snapped dashed connector and a hollow marker. */
export function SnapLayer({ map, snapping }: { map: L.Map | null; snapping: SnapInfo[] }) {
  const g = useGroup(map);
  useEffect(() => {
    if (!g) return;
    g.clearLayers();
    snapping.forEach((s) => {
      if (s.distance_km > 0.01) g.addLayer(L.polyline([toLatLng(s.input), toLatLng(s.snapped)], { color: '#5f6368', weight: 2, dashArray: '3 5', interactive: false }));
      g.addLayer(L.circleMarker(toLatLng(s.snapped), { radius: 5, color: '#202124', weight: 2, fillColor: '#fff', fillOpacity: 1 })
        .bindTooltip(`Snapped ${esc(s.role)} — moved ${s.distance_km.toFixed(2)} km${s.method ? ` (${esc(s.method)})` : ''}`));
    });
  }, [g, snapping]);
  return null;
}

/** Origin (white circle), stops (numbered), destination (red pin) like Google directions. */
export function EndpointsLayer({ map, origin, destination, stops }: { map: L.Map | null; origin: Endpoint | null; destination: Endpoint | null; stops: Endpoint[] }) {
  const g = useGroup(map);
  useEffect(() => {
    if (!g) return;
    g.clearLayers();
    if (origin) {
      g.addLayer(L.circleMarker([origin.lat, origin.lon], { radius: 7, color: '#202124', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`Origin: ${esc(origin.label)}`));
    }
    stops.forEach((s, i) => {
      g.addLayer(L.marker([s.lat, s.lon], {
        icon: L.divIcon({
          className: '',
          html: `<div style="width:22px;height:22px;border-radius:50%;background:#fff;border:3px solid #202124;display:flex;align-items:center;justify-content:center;font:700 11px Roboto,sans-serif;color:#202124">${i + 1}</div>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        }),
      }).bindTooltip(`Stop ${i + 1}: ${esc(s.label)}`));
    });
    if (destination) {
      g.addLayer(L.marker([destination.lat, destination.lon], { icon: pinIcon('#ea4335', '#a50e0e', false), zIndexOffset: 900 }).bindTooltip(`Destination: ${esc(destination.label)}`));
    }
  }, [g, origin, destination, stops]);
  return null;
}

/** Saved exclusion zones (effective geometry); zones not in force are dimmed. */
export function ZonesLayer({ map, zones }: { map: L.Map | null; zones: ZoneOut[] }) {
  const g = useGroup(map);
  useEffect(() => {
    if (!g) return;
    g.clearLayers();
    zones.forEach((z) => {
      const live = z.effective_now;
      g.addLayer(
        L.geoJSON(z.geometry as unknown as GeoJSON.GeoJsonObject, {
          style: {
            color: live ? '#d93025' : '#9aa0a6',
            weight: live ? 2 : 1.5,
            dashArray: live ? undefined : '4 6',
            fillColor: live ? '#d93025' : '#9aa0a6',
            fillOpacity: live ? 0.15 : 0.05,
          },
        }).bindTooltip(`<strong>${esc(z.name)}</strong><br/>${live ? 'Exclusion zone in force' : z.active ? 'Active, outside validity window' : 'Inactive'} · buffer ${z.buffer_km} km`, { sticky: true }),
      );
    });
  }, [g, zones]);
  return null;
}

/** Zone being drawn. */
export function DraftLayer({ map, draft }: { map: L.Map | null; draft: ZoneDraft | null }) {
  const g = useGroup(map);
  useEffect(() => {
    if (!g) return;
    g.clearLayers();
    if (!draft) return;
    const style = { color: '#d93025', weight: 2, dashArray: '6 5', fillOpacity: 0.12 };
    const v = (p: [number, number]) => L.circleMarker(p, { radius: 5, color: '#fff', weight: 2, fillColor: '#d93025', fillOpacity: 1 });
    if (draft.kind === 'polygon') {
      const ll = draft.vertices.map(toLatLng);
      if (ll.length >= 2) g.addLayer(draft.closed ? L.polygon(ll, style) : L.polyline(ll, style));
      ll.forEach((p) => g.addLayer(v(p)));
    } else if (draft.center) {
      const c = toLatLng(draft.center);
      if (draft.radiusKm > 0) g.addLayer(L.circle(c, { ...style, radius: draft.radiusKm * 1000 }));
      g.addLayer(v(c));
    }
  }, [g, draft]);
  return null;
}

/** Reroute "current position" marker. */
export function PositionLayer({ map, position }: { map: L.Map | null; position: LonLat | null }) {
  const g = useGroup(map);
  useEffect(() => {
    if (!g) return;
    g.clearLayers();
    if (position) {
      g.addLayer(L.circleMarker([position.lat, position.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).bindTooltip('Current position (reroute from here)'));
    }
  }, [g, position]);
  return null;
}
