import { useEffect, useRef, useState } from 'react';
import { maplibregl } from '../components/maps/maplibre';
import { type GeoJSONSource } from 'maplibre-gl';
import { buildStyle } from '../components/maps/style';
import { esc, prefersReducedMotion, unwrap, type FC } from '../components/maps/overlay';
import type { Position } from '../types';
import { SHOWCASE } from './showcase';

interface Track {
  pts: Position[];
  cum: number[];
  total: number;
}

const track = (coords: Position[]): Track => {
  const pts = unwrap(coords);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i - 1];
    const [x2, y2] = pts[i];
    const k = Math.cos(((y1 + y2) / 2) * (Math.PI / 180));
    cum.push(cum[i - 1] + Math.hypot((x2 - x1) * k, y2 - y1));
  }
  return { pts, cum, total: cum[cum.length - 1] };
};

/** Sub-line of a track between fractions a..b (0..1). */
const slice = (t: Track, a: number, b: number): Position[] => {
  const at = (d: number): Position => {
    let i = 1;
    while (i < t.cum.length - 1 && t.cum[i] < d) i++;
    const seg = t.cum[i] - t.cum[i - 1] || 1;
    const f = Math.max(0, Math.min(1, (d - t.cum[i - 1]) / seg));
    return [t.pts[i - 1][0] + (t.pts[i][0] - t.pts[i - 1][0]) * f, t.pts[i - 1][1] + (t.pts[i][1] - t.pts[i - 1][1]) * f];
  };
  const da = a * t.total;
  const db = b * t.total;
  const out: Position[] = [at(da)];
  for (let i = 0; i < t.pts.length; i++) if (t.cum[i] > da && t.cum[i] < db) out.push(t.pts[i]);
  out.push(at(db));
  return out;
};

interface Props {
  ports: { name: string; lon: number; lat: number }[];
  onFailed: () => void;
}

/**
 * Interactive hero globe: NASA Blue Marble imagery on a MapLibre globe with a daylight atmosphere. The Earth is centred
 * in the viewport at every size; the copy is an overlay (left on wide screens, top on narrow ones). The lines are real routes computed
 * by the VoyageIQ engine (see SHOWCASE.note); the moving highlights only show direction of travel and are not vessels.
 *
 * India is the focal point: the camera sways gently around it (never a free spin that would turn the view to an
 * empty ocean), pauses while the visitor drags or zooms, and eases back to the India view once they let go.
 */

/** Resting view: India with the northern Indian Ocean below it. */
export const INDIA_VIEW = { lng: 80, lat: 15 };
/** Automatic sway around INDIA_VIEW: amplitude in degrees and period in ms. India stays near the globe's centre. */
const SWAY = { lng: 16, lat: 4, periodMs: 70_000 };
/** Idle time before the camera starts easing back, and how long the ease-in of the return takes. */
const RESUME_AFTER_MS = 3500;
const RESUME_RAMP_MS = 3000;
/** Fastest the camera glides back towards India after the visitor has moved it away. */
const RETURN_DEG_PER_S = 22;

/**
 * Where the globe sits for a w×h hero: always centred in the viewport (the copy is an overlay and never moves it),
 * with radius R; `measure` is an on-screen edge used to fit the zoom to R.
 */
export function heroFrame(w: number, h: number, scrollbar = 0) {
  const vw = w + scrollbar; // the hero is the page width; a classic vertical scrollbar takes the rest of 100vw
  const R = vw >= 1024 && vw / h >= 1.05 ? Math.min(h * 0.62, vw * 0.45) : Math.min(vw * (vw < 640 ? 0.84 : 0.7), h * 0.5);
  // Centre at 50vw: shifting by the scrollbar width moves the camera centre half of it to the right.
  const cx = vw / 2;
  const cy = h / 2;
  // Fit along whichever edge is on screen (a tall globe bleeds off the top and bottom, a wide one off the sides).
  const measure: 'left' | 'top' = cx - R >= cy - R ? 'left' : 'top';
  return { R, cx, cy, measure, padding: { left: scrollbar, right: 0, top: 0, bottom: 0 } };
}

/** Width of a classic (space-taking) vertical page scrollbar; 0 for overlay scrollbars. */
const scrollbarWidth = () => Math.max(0, window.innerWidth - document.documentElement.clientWidth);

/** Distance from the globe centre to its visible edge along one ray (a point is on the globe when it round-trips). */
function edgeDistance(map: maplibregl.Map, f: ReturnType<typeof heroFrame>): number {
  const max = f.measure === 'left' ? f.cx : f.cy;
  const at = (d: number): [number, number] => (f.measure === 'left' ? [f.cx - d, f.cy] : [f.cx, f.cy - d]);
  const onGlobe = (d: number) => {
    const [x, y] = at(d);
    const p = map.project(map.unproject([x, y]));
    return Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1;
  };
  if (onGlobe(max - 1)) return max;
  let lo = 0;
  let hi = max - 1;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (onGlobe(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Zoom at which the globe's visible radius is `frame.R` (bisection on the live projection: the perspective camera
 * makes the silhouette larger than the 90-degree radius, and globe radius does not scale as 2^zoom).
 */
function fitHero(map: maplibregl.Map, frame: ReturnType<typeof heroFrame>): number {
  map.setPadding(frame.padding);
  let lo = 0;
  let hi = 6;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    map.jumpTo({ zoom: mid });
    if (edgeDistance(map, frame) < frame.R) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Shortest signed longitude difference b − a in degrees. */
const dLng = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

export default function HeroGlobe({ ports, onFailed }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const restZoom = useRef(2);
  const [loaded, setLoaded] = useState(false);
  const failed = useRef(onFailed);
  useEffect(() => {
    failed.current = onFailed;
  });

  useEffect(() => {
    if (!el.current) return;
    let map: maplibregl.Map;
    try {
      const style = buildStyle('imagery', 'globe');
      // Brighter, slightly warmer daylight for the hero.
      style.sky = { ...style.sky, 'atmosphere-blend': 1 };
      const host = el.current.parentElement!;
      const f = heroFrame(host.clientWidth, host.clientHeight, scrollbarWidth());
      map = new maplibregl.Map({
        container: el.current,
        style,
        center: [INDIA_VIEW.lng, INDIA_VIEW.lat],
        zoom: 2,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        minZoom: 0.4,
        maxZoom: 5.5,
        attributionControl: { compact: true },
        cooperativeGestures: true,
        dragRotate: false,
        pitchWithRotate: false,
        renderWorldCopies: false,
      });
      // The globe projection is only active once the style has loaded; measure then.
      map.once('style.load', () => {
        restZoom.current = fitHero(map, f);
        map.jumpTo({ zoom: restZoom.current });
      });
    } catch {
      failed.current();
      return;
    }
    mapRef.current = map;
    if (import.meta.env.DEV) (window as unknown as { __heroMap?: maplibregl.Map }).__heroMap = map;
    map.touchZoomRotate.disableRotation();
    map.on('error', (e) => {
      if (String(e.error?.message ?? '').toLowerCase().includes('webgl')) failed.current();
    });

    const tracks = SHOWCASE.routes.map((r) => track(r.coordinates));
    let raf = 0;
    let running = true;
    let visible = true;
    let lastInteract = 0;
    let interacting = false;
    const reduced = prefersReducedMotion();

    map.on('load', () => {
      setLoaded(true);
      // Labels and borders stay subtle over imagery.
      for (const id of ['place-city', 'place-town', 'water-name-line', 'water-name-point', 'roads-major', 'buildings', 'pier', 'waterway', 'boundary-country']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
      const routes: FC = {
        type: 'FeatureCollection',
        features: SHOWCASE.routes.map((r, i) => ({
          type: 'Feature',
          properties: { i, title: `${r.from} → ${r.to}`, nm: r.distance_nm, via: r.passages.join(', ') },
          geometry: { type: 'LineString', coordinates: tracks[i].pts },
        })),
      };
      map.addSource('showcase', { type: 'geojson', data: routes });
      map.addLayer({ id: 'showcase-glow', type: 'line', source: 'showcase', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#BFE9DC', 'line-width': 7, 'line-opacity': 0.28, 'line-blur': 4 } });
      map.addLayer({ id: 'showcase', type: 'line', source: 'showcase', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#EFFFFB', 'line-width': 1.6, 'line-opacity': 0.9 } });
      map.addSource('pulses', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'pulses', type: 'line', source: 'pulses', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#FFE7A3', 'line-width': 3, 'line-opacity': 1, 'line-blur': 0.8 } });
      map.addSource('ports', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: ports.map((p) => ({ type: 'Feature', properties: { name: p.name }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) },
      });
      map.addLayer({ id: 'ports', type: 'circle', source: 'ports', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, 1.8, 5, 3.2], 'circle-color': '#FFFFFF', 'circle-stroke-color': 'rgba(124,201,232,0.6)', 'circle-stroke-width': 2.5 } });
      map.addLayer({ id: 'showcase-hit', type: 'line', source: 'showcase', paint: { 'line-width': 14, 'line-opacity': 0 } });

      const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'viq-popup', offset: 10 });
      map.on('mousemove', 'showcase-hit', (e) => {
        const f = e.features?.[0];
        if (!f) return;
        map.getCanvas().style.cursor = 'pointer';
        const via = String(f.properties.via || '');
        popup.setLngLat(e.lngLat)
          .setHTML(`<div class="viq-tip-title">${esc(String(f.properties.title))}</div><div class="viq-tip-sub">${Number(f.properties.nm).toLocaleString()} nm${via ? ` · via ${esc(via)}` : ''}</div><div class="viq-tip-sub">Computed by the VoyageIQ engine</div>`)
          .addTo(map);
      });
      map.on('mouseleave', 'showcase-hit', () => {
        map.getCanvas().style.cursor = '';
        popup.remove();
      });

      if (reduced) return;
      const t0 = performance.now();
      let lastFrame = 0;
      let lastTick = t0;
      let phase = 0;
      const frame = (now: number) => {
        if (!running) return;
        raf = requestAnimationFrame(frame);
        if (!visible || document.hidden || now - lastFrame < 33) return;
        lastFrame = now;
        const pulses: FC = {
          type: 'FeatureCollection',
          features: tracks.map((t, i) => {
            const period = 7000 + i * 900;
            const f = (((now - t0) / period) + i * 0.17) % 1;
            return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: slice(t, Math.max(0, f - 0.05), f) } };
          }),
        };
        (map.getSource('pulses') as GeoJSONSource | undefined)?.setData(pulses);
        // Controlled sway around India. The phase only advances while the camera is under automatic control, and
        // the camera follows the sway target with a damped approach whose strength ramps up after the visitor lets
        // go, so a drag is never undone abruptly and the view always returns to India.
        const dt = Math.min(100, now - lastTick);
        lastTick = now;
        if (interacting || map.isMoving()) return;
        const idle = now - lastInteract;
        if (idle < RESUME_AFTER_MS) return;
        const ramp = Math.min(1, (idle - RESUME_AFTER_MS) / RESUME_RAMP_MS);
        phase += (dt / SWAY.periodMs) * 2 * Math.PI * ramp;
        const target = { lng: INDIA_VIEW.lng + SWAY.lng * Math.sin(phase), lat: INDIA_VIEW.lat + SWAY.lat * Math.sin(phase * 0.6 + 0.8) };
        // Damped approach, capped at RETURN_DEG_PER_S so a long way back (e.g. from the Pacific) is a slow glide.
        const k = 0.05 * ramp * ramp; // per ~33 ms frame: about a 0.7 s time constant once fully resumed
        const cap = (RETURN_DEG_PER_S * dt) / 1000;
        const step = (d: number) => Math.max(-cap, Math.min(cap, d * k));
        const c = map.getCenter();
        const z = map.getZoom();
        map.jumpTo({ center: [c.lng + step(dLng(c.lng, target.lng)), c.lat + step(target.lat - c.lat)], zoom: z + (restZoom.current - z) * k });
      };
      raf = requestAnimationFrame(frame);
    });

    // Visitor interaction pauses the automatic camera; programmatic moves (no originalEvent) do not count.
    const touch = () => {
      lastInteract = performance.now();
    };
    const down = () => {
      interacting = true;
      touch();
    };
    const up = () => {
      interacting = false;
      touch();
    };
    map.on('mousedown', down);
    map.on('touchstart', down);
    map.on('mouseup', up);
    map.on('touchend', up);
    map.on('touchcancel', up);
    map.on('wheel', touch);
    map.on('movestart', (e) => e.originalEvent && touch());
    map.on('moveend', (e) => e.originalEvent && touch());
    window.addEventListener('mouseup', up);

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    });
    io.observe(el.current);

    const container = el.current;
    let resizeTimer = 0;
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const host = container.parentElement;
        if (!host) return;
        const f = heroFrame(host.clientWidth, host.clientHeight, scrollbarWidth());
          map.resize();
        const from = map.getZoom();
        restZoom.current = fitHero(map, f);
        map.jumpTo({ zoom: from });
        map.easeTo({ zoom: restZoom.current, duration: prefersReducedMotion() ? 0 : 400 });
      }, 150);
    };
    window.addEventListener('resize', onResize);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('mouseup', up);
      io.disconnect();
      map.remove();
      mapRef.current = null;
    };
    // Ports arrive once; re-creating the globe for them is not worth it (they are updated below).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    (map.getSource('ports') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: ports.map((p) => ({ type: 'Feature', properties: { name: p.name }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })),
    });
  }, [ports, loaded]);

  return (
    <div
      ref={el}
      className={`absolute inset-0 transition-opacity duration-1000 ${loaded ? 'opacity-100' : 'opacity-0'}`}
      role="img"
      aria-label="Interactive globe showing major ports and example routes computed by VoyageIQ. Drag to rotate; use two fingers on touch screens, or Ctrl and scroll, to zoom."
    />
  );
}
