import React, { useEffect, useMemo, useRef, useState } from 'react';
import { maplibregl } from '../maps/maplibre';
import { Anchor, ArrowUp, Flag, LocateFixed, LogIn, LogOut, MapPin, Pause, Play, X } from 'lucide-react';
import type { Candidate, MetaPassage, Position } from '../../types';
import { buildTrack, trackPosition, segmentAt, wrapLon } from '../../lib/geo';
import { buildVoyageEvents, type VoyageEvent } from '../../lib/voyage';
import { EMPTY, lineFeature, useGeoJson, useStyleReady, type FC, type MapInstance } from '../maps/overlay';

const KM_PER_NM = 1.852;
const MULTIPLIERS = [100, 1000, 10000, 50000];

interface Props {
  map: MapInstance | null;
  candidate: Candidate;
  passages: MetaPassage[];
  originLabel: string;
  destLabel: string;
  stopLabels: string[];
  speedKn: number;
  speedSource: string;
  departureIso: string | null; // from the evaluate request; otherwise the simulation start time is used
  etaFromEvaluateIso: string | null;
  onExit: () => void;
}

const SHIP_HTML = `<div class="ship-icon" style="width:36px;height:36px;display:flex;align-items:center;justify-content:center">
<svg width="36" height="36" viewBox="0 0 36 36"><circle cx="18" cy="18" r="17" fill="rgba(94,211,230,.18)"/>
<path d="M18 4 L27 29 L18 24 L9 29 Z" fill="#2587B8" stroke="#FFFFFF" stroke-width="2.5" stroke-linejoin="round"/></svg></div>`;

const fmtNm = (km: number) => `${(km / KM_PER_NM).toLocaleString(undefined, { maximumFractionDigits: km / KM_PER_NM < 10 ? 1 : 0 })} nm`;
const fmtHours = (h: number) => {
  const d = Math.floor(h / 24);
  const hh = Math.floor(h - d * 24);
  const mm = Math.floor((h - Math.floor(h)) * 60);
  return d > 0 ? `${d} d ${hh} h` : `${hh} h ${String(mm).padStart(2, '0')} min`;
};
const fmtLat = (v: number) => `${Math.abs(v).toFixed(3)}°${v >= 0 ? 'N' : 'S'}`;
const fmtLon = (v: number) => `${Math.abs(v).toFixed(3)}°${v >= 0 ? 'E' : 'W'}`;

const EventIcon: React.FC<{ kind: VoyageEvent['kind'] }> = ({ kind }) => {
  const c = 'h-8 w-8';
  if (kind === 'enter') return <LogIn className={c} />;
  if (kind === 'leave') return <LogOut className={c} />;
  if (kind === 'waypoint') return <MapPin className={c} />;
  if (kind === 'arrive') return <Flag className={c} />;
  return <ArrowUp className={c} />;
};

/**
 * Voyage simulation along a candidate's geometry. Purely client-side interpolation at a chosen
 * speed; it is NOT live vessel tracking (there is no AIS feed).
 */
export const NavigationMode: React.FC<Props> = (p) => {
  const track = useMemo(() => buildTrack(p.candidate.coordinates), [p.candidate.coordinates]);
  const events = useMemo(
    () => buildVoyageEvents(p.candidate, track, p.passages, p.originLabel, p.destLabel, p.stopLabels),
    [p.candidate, track, p.passages, p.originLabel, p.destLabel, p.stopLabels],
  );
  const [km, setKm] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [mult, setMult] = useState(1000);
  const [follow, setFollow] = useState(true);
  const [startedAt] = useState(() => new Date().toISOString());
  const kmRef = useRef(0);
  const shipRef = useRef<maplibregl.Marker | null>(null);
  const ready = useStyleReady(p.map);
  const followRef = useRef(follow);
  useEffect(() => {
    followRef.current = follow;
  });

  const speedKmh = p.speedKn * KM_PER_NM;
  const departure = new Date(p.departureIso ?? startedAt);
  const totalH = track.totalKm / speedKmh;

  // Ship marker on the main map (a simulated position, styled distinctly from any real vessel data)
  useEffect(() => {
    const map = p.map;
    if (!map || track.pts.length === 0) return;
    const start = trackPosition(track, 0);
    const el = document.createElement('div');
    el.innerHTML = SHIP_HTML;
    el.setAttribute('aria-hidden', 'true');
    const ship = new maplibregl.Marker({ element: el, rotationAlignment: 'map' }).setLngLat([start.pos.lon, start.pos.lat]).addTo(map);
    shipRef.current = ship;
    map.jumpTo({ center: [start.pos.lon, start.pos.lat], zoom: 7 });
    const stopFollow = () => setFollow(false);
    map.on('dragstart', stopFollow);
    return () => {
      map.off('dragstart', stopFollow);
      ship.remove();
      shipRef.current = null;
    };
  }, [p.map, track]);

  // Animation loop: advance simulated time by real dt × multiplier
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = Math.min(track.totalKm, kmRef.current + (dt * mult * speedKmh) / 3600);
      kmRef.current = next;
      setKm(next);
      if (next >= track.totalKm) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, mult, speedKmh, track.totalKm]);

  const { pos, course } = trackPosition(track, km);

  // Move/rotate ship and follow camera (every render), trail at lower rate
  useEffect(() => {
    const ship = shipRef.current;
    const map = p.map;
    if (!ship || !map) return;
    ship.setLngLat([pos.lon, pos.lat]);
    ship.setRotation(course);
    if (followRef.current) map.jumpTo({ center: [pos.lon, pos.lat] });
  }, [pos.lat, pos.lon, course, p.map]);

  const trailBucket = Math.floor(km / Math.max(1, track.totalKm / 400));
  const trail = useMemo<FC>(() => {
    const i = segmentAt(track, kmRef.current);
    const travelled: Position[] = [...p.candidate.coordinates.slice(0, i + 1)];
    const cur = trackPosition(track, kmRef.current).pos;
    travelled.push([wrapLon(cur.lon), cur.lat]);
    return travelled.length > 1 ? { type: 'FeatureCollection', features: [lineFeature(travelled)] } : EMPTY;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trailBucket, track, p.candidate.coordinates]);
  useGeoJson(p.map, ready, 'nav-trail', trail, [
    { id: 'nav-trail', type: 'line', source: 'nav-trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#173B50', 'line-width': 4, 'line-opacity': 0.9 } },
  ]);

  // Keyboard: Esc exits, Space toggles play
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') p.onExit();
      if (e.key === ' ' && (e.target as HTMLElement)?.tagName !== 'INPUT') {
        e.preventDefault();
        setPlaying((v) => !v);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [p]);

  const next = events.find((e) => e.km > km + 0.05);
  const transiting = events
    .filter((e) => e.kind === 'enter' && e.km <= km)
    .filter((e) => {
      const name = e.text.replace(/^Enter /, '');
      const leave = events.find((x) => x.kind === 'leave' && x.text === `Leave ${name}`);
      return !leave || leave.km > km;
    })
    .map((e) => e.text.replace(/^Enter /, ''));
  const arrived = km >= track.totalKm - 0.01;
  const elapsedH = km / speedKmh;
  const eta = new Date(departure.getTime() + totalH * 3600e3);

  const scrub = (v: number) => {
    kmRef.current = v;
    setKm(v);
  };

  return (
    <>
      {/* Instruction banner */}
      <div className="glass absolute left-3 right-3 top-3 z-[700] mx-auto max-w-xl overflow-hidden rounded-2xl text-ink sm:left-4 sm:right-auto sm:mx-0 sm:w-[420px]">
        <div className="flex items-center gap-4 px-4 py-3">
          <span className="shrink-0 text-accent">{arrived ? <Anchor className="h-8 w-8" /> : next ? <EventIcon kind={next.kind} /> : <ArrowUp className="h-8 w-8" />}</span>
          <div className="min-w-0">
            {arrived ? (
              <div className="text-xl font-medium leading-tight">Arrived at {p.destLabel}</div>
            ) : next ? (
              <>
                <div className="text-sm opacity-90">In {fmtNm(next.km - km)}</div>
                <div className="line-clamp-2 text-xl font-medium leading-tight">{next.text}</div>
              </>
            ) : null}
          </div>
        </div>
        {(transiting.length > 0 || km === 0) && !arrived && (
          <div className="border-t border-line bg-accent/[0.06] px-4 py-1.5 text-sm text-muted">{transiting.length ? `Transiting ${transiting.join(', ')}` : events[0]?.text}</div>
        )}
      </div>

      {/* Simulation label */}
      <div className="glass absolute right-3 top-3 z-[700] hidden rounded-full px-3 py-1.5 text-[12px] font-medium text-warn sm:block">
        Voyage simulation: not live vessel tracking (no AIS feed)
      </div>

      {!follow && (
        <button type="button" onClick={() => setFollow(true)} className="glass absolute bottom-44 left-1/2 z-[700] flex -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-accent sm:bottom-36">
          <LocateFixed className="h-4 w-4" /> Re-center
        </button>
      )}

      {/* Bottom bar */}
      <div className="glass absolute inset-x-0 bottom-0 z-[700] rounded-t-2xl px-4 pb-3 pt-3 sm:inset-x-auto sm:bottom-4 sm:left-1/2 sm:w-[720px] sm:-translate-x-1/2 sm:rounded-2xl">
        <p className="mb-2 text-[11px] font-medium text-warn sm:hidden">Voyage simulation · not live vessel tracking (no AIS feed)</p>
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => (arrived ? (scrub(0), setPlaying(true)) : setPlaying(!playing))}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-abyss shadow hover:bg-accent-strong" aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? <Pause className="h-5 w-5 fill-abyss" /> : <Play className="h-5 w-5 fill-abyss" />}
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="text-xl font-medium text-ok">{fmtHours(Math.max(0, totalH - elapsedH))}</span>
              <span className="text-sm text-muted">{fmtNm(track.totalKm - km)} left</span>
              <span className="text-sm text-muted">ETA {eta.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
            </div>
            <div className="truncate text-xs text-muted">
              Elapsed {fmtHours(elapsedH)} · {fmtLat(pos.lat)} {fmtLon(pos.lon)} · course {Math.round(course).toString().padStart(3, '0')}° · {p.speedKn} kn ({p.speedSource})
            </div>
          </div>
          <select value={mult} onChange={(e) => setMult(Number(e.target.value))} className="h-9 rounded-full border border-line bg-panel px-2 text-sm text-ink" aria-label="Simulation speed">
            {MULTIPLIERS.map((m) => <option key={m} value={m}>{m.toLocaleString()}×</option>)}
          </select>
          <button type="button" onClick={p.onExit} className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-danger px-4 text-sm font-medium text-white hover:bg-danger/80">
            <X className="h-4 w-4" /> Exit
          </button>
        </div>
        <div className="relative mt-2">
          <input type="range" min={0} max={track.totalKm} step={track.totalKm / 2000 || 1} value={km} onChange={(e) => scrub(Number(e.target.value))} className="w-full accent-[#2587B8]" aria-label="Voyage timeline" />
          <div className="pointer-events-none absolute inset-x-0 top-0 h-full">
            {events.filter((e) => e.kind !== 'depart' && e.kind !== 'arrive').map((e, i) => (
              <span key={i} title={e.text} className="absolute top-[3px] h-2.5 w-0.5 bg-warn" style={{ left: `${(e.km / track.totalKm) * 100}%` }} />
            ))}
          </div>
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted">
          <span>Departure {departure.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{p.departureIso ? '' : ' (simulation start)'}</span>
          {p.etaFromEvaluateIso && <span>Evaluate ETA {new Date(p.etaFromEvaluateIso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
        </div>
      </div>
    </>
  );
};
