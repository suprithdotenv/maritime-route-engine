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
 * Interactive hero globe: NASA Blue Marble imagery on a MapLibre globe with a daylight atmosphere, framed as a
 * planet rising from the bottom of the viewport (the copy sits in the sky above it, never on top of the Earth).
 * The lines are real routes computed by the VoyageIQ engine (see SHOWCASE.note); the moving highlights only
 * show direction of travel and are not vessels.
 *
 * The globe centre lies below the viewport, which camera padding cannot reach (MapLibre clamps it to the
 * container), so the map container is taller than the hero and clipped by it. Globe radius does not scale as 2^zoom
 * (the globe projection compensates), so the zoom for a wanted radius is found by measuring the projection.
 */
export function heroFrame(w: number, h: number) {
  let radius: number;
  let top: number;
  if (w >= 1024) {
    top = 0.47;
    radius = Math.min(h * 0.98, w * 0.62);
  } else if (w >= 640) {
    top = 0.52;
    radius = Math.min(h * 0.75, w * 0.8);
  } else {
    top = 0.6;
    radius = Math.min(w * 0.92, h * 0.55);
  }
  const topPx = Math.round(top * h);
  const centreY = topPx + radius;
  const containerH = Math.max(h, Math.ceil(centreY + 4));
  return { radius, topPx, containerH, padding: { top: Math.max(0, 2 * centreY - containerH), left: 0, right: 0, bottom: 0 } };
}

/** Screen y of the globe's visible top edge in the centre column (a point is on the globe when it round-trips). */
function visibleTop(map: maplibregl.Map, below: number): number {
  const x = map.getContainer().clientWidth / 2;
  const onGlobe = (y: number) => Math.abs(map.project(map.unproject([x, y])).y - y) < 1;
  let lo = 0;
  let hi = below;
  if (onGlobe(lo)) return 0;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (onGlobe(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Zoom at which the globe's visible top edge lands at `topPx` with the camera padding of `frame` (bisection on the
 * live projection: the perspective camera makes the silhouette larger than the 90-degree radius).
 */
function fitHero(map: maplibregl.Map, frame: ReturnType<typeof heroFrame>): number {
  const centreY = frame.topPx + frame.radius;
  map.setPadding(frame.padding);
  let lo = 0;
  let hi = 6;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    map.jumpTo({ zoom: mid });
    if (visibleTop(map, centreY) > frame.topPx) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export default function HeroGlobe({ ports, onFailed }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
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
      const f = heroFrame(host.clientWidth, host.clientHeight);
      el.current.style.height = `${f.containerH}px`;
      map = new maplibregl.Map({
        container: el.current,
        style,
        center: [74, -6],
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
      map.once('style.load', () => map.jumpTo({ zoom: fitHero(map, f) }));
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
      map.addLayer({ id: 'showcase-glow', type: 'line', source: 'showcase', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#B9E5DA', 'line-width': 7, 'line-opacity': 0.28, 'line-blur': 4 } });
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
        // Slow drift eastward while nobody is interacting.
        if (now - lastInteract > 4000 && !map.isMoving()) {
          const c = map.getCenter();
          map.jumpTo({ center: [c.lng + 0.06, c.lat] });
        }
      };
      raf = requestAnimationFrame(frame);
    });

    const touch = () => {
      lastInteract = performance.now();
    };
    map.on('mousedown', touch);
    map.on('touchstart', touch);
    map.on('wheel', touch);
    map.on('dragstart', touch);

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
        const f = heroFrame(host.clientWidth, host.clientHeight);
        container.style.height = `${f.containerH}px`;
        map.resize();
        const from = map.getZoom();
        const zoom = fitHero(map, f);
        map.jumpTo({ zoom: from });
        map.easeTo({ zoom, duration: prefersReducedMotion() ? 0 : 400 });
      }, 150);
    };
    window.addEventListener('resize', onResize);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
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
      className={`absolute inset-x-0 top-0 transition-opacity duration-1000 ${loaded ? 'opacity-100' : 'opacity-0'}`}
      role="img"
      aria-label="Interactive globe showing major ports and example routes computed by VoyageIQ. Drag to rotate; use two fingers on touch screens, or Ctrl and scroll, to zoom."
    />
  );
}
