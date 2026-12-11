import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { Crosshair, Maximize2 } from 'lucide-react';
import type { Candidate, Endpoint, LonLat, MapMode, Position, SnapInfo, ZoneDraft, ZoneOut } from '../types';
import { candidateColor } from '../lib/format';
import { round4, wrapLon } from '../lib/geo';

export type FocusRequest =
  | { kind: 'zone'; zone: ZoneOut; nonce: number }
  | { kind: 'fit'; nonce: number };

interface MapComponentProps {
  origin: Endpoint | null;
  destination: Endpoint | null;
  waypoints: LonLat[];
  candidates: Candidate[];
  selectedId: string | null;
  onSelectCandidate: (id: string) => void;
  previousRoute: { label: string; coordinates: Position[] } | null;
  snapping: SnapInfo[];
  zones: ZoneOut[];
  draft: ZoneDraft | null;
  currentPosition: LonLat | null;
  mode: MapMode;
  onMapClick: (coord: LonLat) => void;
  onMapDoubleClick: () => void;
  fitKey: number;
  focus: FocusRequest | null;
}

// Convert GeoJSON [lon, lat] to Leaflet [lat, lon]
const toLatLng = (pt: Position): [number, number] => [pt[1], pt[0]];

// Break lines crossing the antimeridian to prevent wrap-around lines
function splitAntimeridian(pts: Position[]): Position[][] {
  if (pts.length === 0) return [];
  const segments: Position[][] = [];
  let currentSegment: Position[] = [pts[0]];

  for (let i = 1; i < pts.length; i++) {
    const prevLon = pts[i - 1][0];
    const currLon = pts[i][0];
    // If longitude jump exceeds 180 degrees, it crosses the date line
    if (Math.abs(currLon - prevLon) > 180) {
      segments.push(currentSegment);
      currentSegment = [pts[i]];
    } else {
      currentSegment.push(pts[i]);
    }
  }
  if (currentSegment.length > 0) {
    segments.push(currentSegment);
  }
  return segments;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function endpointIcon(letter: string, color: string, pulse: string) {
  return L.divIcon({
    className: '',
    html: `<div style="position:relative;width:24px;height:24px;"><div class="${pulse}"></div>
      <div style="position:absolute;top:2px;left:2px;width:20px;height:20px;background:${color};border:2px solid #fff;border-radius:50%;
      box-shadow:0 4px 10px rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;color:#0f172a;font-weight:700;font-size:11px;">${letter}</div></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

function numberIcon(n: number) {
  return L.divIcon({
    className: '',
    html: `<div style="width:22px;height:22px;background:#6366f1;border:2px solid #fff;border-radius:50%;display:flex;align-items:center;
      justify-content:center;color:#fff;font-weight:700;font-size:11px;box-shadow:0 2px 6px rgba(0,0,0,.6);">${n}</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

const positionIcon = L.divIcon({
  className: '',
  html: `<div style="width:26px;height:26px;background:#0f172a;border:2px solid #a5b4fc;border-radius:6px;display:flex;align-items:center;
    justify-content:center;color:#a5b4fc;font-size:14px;box-shadow:0 2px 8px rgba(0,0,0,.6);">&#9875;</div>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

const MODE_HINT: Record<MapMode, string> = {
  none: '',
  origin: 'Click the map to set the origin',
  destination: 'Click the map to set the destination',
  waypoint: 'Click the map to append mandatory waypoints',
  'zone-polygon': 'Click to add polygon vertices — double-click or “Finish polygon” to close',
  'zone-circle': 'Click the map to place the circle centre',
  position: 'Click the map to set the vessel’s current position',
};

export const MapComponent: React.FC<MapComponentProps> = (props) => {
  const {
    origin, destination, waypoints, candidates, selectedId, onSelectCandidate, previousRoute, snapping,
    zones, draft, currentPosition, mode, onMapClick, onMapDoubleClick, fitKey, focus,
  } = props;
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layers = useRef<Record<string, L.LayerGroup>>({});
  const clickRef = useRef(onMapClick);
  const dblRef = useRef(onMapDoubleClick);
  const modeRef = useRef(mode);
  const selectRef = useRef(onSelectCandidate);
  useEffect(() => {
    clickRef.current = onMapClick;
    dblRef.current = onMapDoubleClick;
    modeRef.current = mode;
    selectRef.current = onSelectCandidate;
  });

  // 1. Initialise Leaflet map
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [20.0, 55.0],
      zoom: 3,
      minZoom: 2,
      maxZoom: 18,
      zoomControl: false,
      worldCopyJump: true,
    });
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    const oceanGroup = L.layerGroup([
      L.tileLayer('https://services.arcgisonline.com/arcgis/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'Tiles &copy; Esri &mdash; GEBCO, NOAA, National Geographic', maxZoom: 13,
      }),
      L.tileLayer('https://services.arcgisonline.com/arcgis/rest/services/Ocean/World_Ocean_Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom: 13 }),
    ]);
    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 19,
    });
    const darkGroup = L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { attribution: 'Tiles &copy; Esri', maxZoom: 16 }),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16 }),
    ]);
    const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      attribution: 'Tiles &copy; Esri &mdash; Earthstar Geographics', maxZoom: 18,
    });
    oceanGroup.addTo(map);
    L.control.layers({ 'Ocean basemap': oceanGroup, OpenStreetMap: osm, 'Dark canvas': darkGroup, 'Satellite imagery': satellite }, undefined, { position: 'topright' }).addTo(map);

    // Draw order: zones under routes under markers
    for (const k of ['zones', 'draft', 'previous', 'candidates', 'snapping', 'markers', 'waypoints', 'position']) {
      layers.current[k] = L.layerGroup().addTo(map);
    }

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (modeRef.current === 'none') return;
      const ll = e.latlng;
      clickRef.current({ lon: round4(wrapLon(ll.lng)), lat: round4(ll.lat) });
    });
    map.on('dblclick', () => {
      if (modeRef.current === 'zone-polygon') dblRef.current();
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      layers.current = {};
    };
  }, []);

  // 2. Cursor + double-click zoom depend on mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapContainerRef.current) return;
    mapContainerRef.current.style.cursor = mode === 'none' ? '' : 'crosshair';
    if (mode === 'zone-polygon') map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
  }, [mode]);

  // 3. Saved exclusion zones (effective, buffered geometry); inactive / out-of-window ones dimmed
  useEffect(() => {
    const g = layers.current.zones;
    if (!g) return;
    g.clearLayers();
    zones.forEach((z) => {
      const live = z.effective_now;
      const layer = L.geoJSON(z.geometry as unknown as GeoJSON.GeoJsonObject, {
        style: {
          color: live ? '#f43f5e' : '#64748b',
          weight: live ? 2 : 1.5,
          dashArray: live ? undefined : '4 6',
          fillColor: live ? '#f43f5e' : '#64748b',
          fillOpacity: live ? 0.18 : 0.06,
          opacity: live ? 0.9 : 0.6,
        },
      }).bindTooltip(
        `<strong>${esc(z.name)}</strong><br/>${live ? 'In force' : z.active ? 'Active, outside validity window' : 'Inactive'} · buffer ${z.buffer_km} km`,
        { sticky: true },
      );
      g.addLayer(layer);
    });
  }, [zones]);

  // 4. Zone being drawn
  useEffect(() => {
    const g = layers.current.draft;
    if (!g) return;
    g.clearLayers();
    if (!draft) return;
    const style = { color: '#fb7185', weight: 2, dashArray: '5 5', fillOpacity: 0.12 };
    if (draft.kind === 'polygon') {
      const ll = draft.vertices.map(toLatLng);
      if (ll.length >= 2) g.addLayer(draft.closed ? L.polygon(ll, style) : L.polyline(ll, style));
      ll.forEach((p) => g.addLayer(L.circleMarker(p, { radius: 4, color: '#fff', weight: 1.5, fillColor: '#fb7185', fillOpacity: 1 })));
    } else if (draft.center) {
      const c = toLatLng(draft.center);
      if (draft.radiusKm > 0) g.addLayer(L.circle(c, { ...style, radius: draft.radiusKm * 1000 }));
      g.addLayer(L.circleMarker(c, { radius: 4, color: '#fff', weight: 1.5, fillColor: '#fb7185', fillOpacity: 1 }));
    }
  }, [draft]);

  // 5. Previous route (reroute context)
  useEffect(() => {
    const g = layers.current.previous;
    if (!g) return;
    g.clearLayers();
    if (!previousRoute || previousRoute.coordinates.length < 2) return;
    splitAntimeridian(previousRoute.coordinates).forEach((seg) => {
      g.addLayer(L.polyline(seg.map(toLatLng), { color: '#94a3b8', weight: 3, dashArray: '2 8', opacity: 0.8 })
        .bindTooltip(`Previous route: ${esc(previousRoute.label)}`, { sticky: true }));
    });
  }, [previousRoute]);

  // 6. Candidate routes: distinct colours, selected drawn last and emphasised
  useEffect(() => {
    const g = layers.current.candidates;
    if (!g) return;
    g.clearLayers();
    const order = candidates.map((c, i) => ({ c, i })).sort((a, b) => Number(a.c.id === selectedId) - Number(b.c.id === selectedId));
    order.forEach(({ c, i }) => {
      if (c.coordinates.length < 2) return;
      const selected = c.id === selectedId;
      const color = candidateColor(i);
      splitAntimeridian(c.coordinates).forEach((seg) => {
        const ll = seg.map(toLatLng);
        if (selected) g.addLayer(L.polyline(ll, { color, weight: 10, opacity: 0.25, interactive: false }));
        const line = L.polyline(ll, { color, weight: selected ? 4.5 : 3, opacity: selected ? 1 : 0.55, dashArray: selected ? undefined : '8 6' })
          .bindTooltip(`#${c.rank} ${esc(c.label)} — ${c.distance_km.toLocaleString(undefined, { maximumFractionDigits: 0 })} km`, { sticky: true });
        line.on('click', () => {
          if (modeRef.current === 'none') selectRef.current(c.id);
        });
        g.addLayer(line);
      });
    });
  }, [candidates, selectedId]);

  // 7. Snapped points (input → snapped)
  useEffect(() => {
    const g = layers.current.snapping;
    if (!g) return;
    g.clearLayers();
    snapping.forEach((s) => {
      const inp = toLatLng(s.input);
      const snp = toLatLng(s.snapped);
      if (s.distance_km > 0.01) g.addLayer(L.polyline([inp, snp], { color: '#e2e8f0', weight: 1.5, dashArray: '3 4', opacity: 0.9 }));
      g.addLayer(
        L.circleMarker(snp, { radius: 5, color: '#e2e8f0', weight: 2, fillColor: '#0f172a', fillOpacity: 1 })
          .bindTooltip(`Snapped ${esc(s.role)} (moved ${s.distance_km.toFixed(2)} km${s.method ? `, ${esc(s.method)}` : ''})`),
      );
    });
  }, [snapping]);

  // 8. Origin / destination markers
  useEffect(() => {
    const g = layers.current.markers;
    if (!g) return;
    g.clearLayers();
    if (origin) g.addLayer(L.marker([origin.lat, origin.lon], { icon: endpointIcon('O', '#10b981', 'marker-pulse-emerald') }).bindTooltip(`Origin: ${esc(origin.label)}`));
    if (destination) g.addLayer(L.marker([destination.lat, destination.lon], { icon: endpointIcon('D', '#f43f5e', 'marker-pulse-rose') }).bindTooltip(`Destination: ${esc(destination.label)}`));
  }, [origin, destination]);

  // 9. Numbered mandatory waypoints
  useEffect(() => {
    const g = layers.current.waypoints;
    if (!g) return;
    g.clearLayers();
    waypoints.forEach((w, i) => g.addLayer(L.marker([w.lat, w.lon], { icon: numberIcon(i + 1) }).bindTooltip(`Waypoint ${i + 1}`)));
  }, [waypoints]);

  // 10. Current position for rerouting
  useEffect(() => {
    const g = layers.current.position;
    if (!g) return;
    g.clearLayers();
    if (currentPosition) g.addLayer(L.marker([currentPosition.lat, currentPosition.lon], { icon: positionIcon }).bindTooltip('Current position'));
  }, [currentPosition]);

  const fitAll = () => {
    const map = mapRef.current;
    if (!map) return;
    const pts: [number, number][] = [];
    candidates.forEach((c) => c.coordinates.forEach((p) => pts.push(toLatLng(p))));
    if (pts.length === 0) {
      if (origin) pts.push([origin.lat, origin.lon]);
      if (destination) pts.push([destination.lat, destination.lon]);
      waypoints.forEach((w) => pts.push([w.lat, w.lon]));
    }
    if (pts.length === 1) map.setView(pts[0], 6);
    else if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 8 });
  };

  // 11. Auto-fit when a new result arrives
  useEffect(() => {
    if (fitKey > 0) fitAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  // 12. Explicit focus requests
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    if (focus.kind === 'fit') fitAll();
    else {
      const b = L.geoJSON(focus.zone.geometry as unknown as GeoJSON.GeoJsonObject).getBounds();
      if (b.isValid()) map.fitBounds(b, { padding: [80, 80], maxZoom: 9 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  return (
    <div className="relative h-full w-full">
      <div ref={mapContainerRef} className="h-full w-full" />

      {mode !== 'none' && (
        <div className="absolute left-1/2 top-4 z-[500] flex -translate-x-1/2 items-center gap-2 rounded-full border border-cyan-500/80 bg-slate-900/95 px-4 py-2 text-xs font-semibold text-cyan-300 shadow-2xl">
          <Crosshair className="h-4 w-4 text-cyan-400" />
          <span>{MODE_HINT[mode]}</span>
        </div>
      )}

      <div className="absolute bottom-6 right-14 z-[500]">
        <button
          type="button"
          onClick={fitAll}
          className="flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900/90 p-2.5 text-slate-200 shadow-xl hover:border-cyan-500 hover:text-cyan-400"
          title="Fit routes to screen"
          aria-label="Fit routes to screen"
        >
          <Maximize2 className="h-4 w-4" />
        </button>
      </div>

      <div className="absolute bottom-6 left-4 z-[500] hidden space-y-1.5 rounded-xl border border-slate-800 bg-slate-900/90 p-3 text-[11px] text-slate-300 shadow-xl md:block">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-200">Legend</div>
        {candidates.map((c, i) => (
          <div key={c.id} className="flex items-center gap-2">
            <span className="h-1 w-5 rounded" style={{ background: candidateColor(i), opacity: c.id === selectedId ? 1 : 0.6 }} />
            <span className={c.id === selectedId ? 'font-semibold text-white' : ''}>#{c.rank} {c.label}</span>
          </div>
        ))}
        {previousRoute && (
          <div className="flex items-center gap-2"><span className="w-5 border-t-2 border-dotted border-slate-400" /> Previous route</div>
        )}
        <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border border-rose-500 bg-rose-500/30" /> Exclusion zone in force</div>
        <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border border-dashed border-slate-500 bg-slate-500/10" /> Zone inactive / outside window</div>
        <div className="flex items-center gap-2"><span className="h-3 w-3 rounded-full border-2 border-slate-200 bg-slate-900" /> Snapped point</div>
        <div className="flex items-center gap-2"><span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-indigo-500 text-[8px] font-bold text-white">1</span> Mandatory waypoint</div>
      </div>
    </div>
  );
};
