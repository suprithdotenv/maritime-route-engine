import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Anchor, ArrowUp, Flag, LocateFixed, LogIn, LogOut, MapPin, Pause, Play, X } from 'lucide-react';
import type { Candidate, MetaPassage, Position } from '../../types';
import { buildTrack, trackPosition, segmentAt, wrapLon } from '../../lib/geo';
import { buildVoyageEvents, type VoyageEvent } from '../../lib/voyage';
import { splitAntimeridian } from '../maps/layers';

const KM_PER_NM = 1.852;
const MULTIPLIERS = [100, 1000, 10000, 50000];

interface Props {
  map: L.Map | null;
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
<svg width="36" height="36" viewBox="0 0 36 36"><circle cx="18" cy="18" r="17" fill="rgba(26,115,232,.18)"/>
<path d="M18 4 L27 29 L18 24 L9 29 Z" fill="#1a73e8" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg></div>`;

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
  const shipRef = useRef<L.Marker | null>(null);
  const trailRef = useRef<L.LayerGroup | null>(null);
  const followRef = useRef(follow);
  useEffect(() => {
    followRef.current = follow;
  });

  const speedKmh = p.speedKn * KM_PER_NM;
  const departure = new Date(p.departureIso ?? startedAt);
  const totalH = track.totalKm / speedKmh;

  // Ship marker + travelled trail on the main map
  useEffect(() => {
    const map = p.map;
    if (!map || track.pts.length === 0) return;
    const start = trackPosition(track, 0);
    const ship = L.marker([start.pos.lat, start.pos.lon], {
      icon: L.divIcon({ className: '', html: SHIP_HTML, iconSize: [36, 36], iconAnchor: [18, 18] }),
      zIndexOffset: 5000,
      interactive: false,
      keyboard: false,
    }).addTo(map);
    const trail = L.layerGroup().addTo(map);
    shipRef.current = ship;
    trailRef.current = trail;
    map.setView([start.pos.lat, start.pos.lon], 9, { animate: false });
    const stopFollow = () => setFollow(false);
    map.on('dragstart', stopFollow);
    return () => {
      map.off('dragstart', stopFollow);
      ship.remove();
      trail.remove();
      shipRef.current = null;
      trailRef.current = null;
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
    ship.setLatLng([pos.lat, pos.lon]);
    const el = ship.getElement()?.querySelector('.ship-icon') as HTMLElement | null;
    if (el) el.style.transform = `rotate(${course}deg)`;
    if (followRef.current) map.setView([pos.lat, pos.lon], map.getZoom(), { animate: false });
  }, [pos.lat, pos.lon, course, p.map]);

  const trailBucket = Math.floor(km / Math.max(1, track.totalKm / 400));
  useEffect(() => {
    const g = trailRef.current;
    if (!g) return;
    g.clearLayers();
    const i = segmentAt(track, kmRef.current);
    const travelled: Position[] = [...p.candidate.coordinates.slice(0, i + 1)];
    const cur = trackPosition(track, kmRef.current).pos;
    travelled.push([wrapLon(cur.lon), cur.lat]);
    splitAntimeridian(travelled).forEach((seg) =>
      g.addLayer(L.polyline(seg.map((q) => [q[1], q[0]] as [number, number]), { color: '#7baaf7', weight: 6, opacity: 1, interactive: false })),
    );
  }, [trailBucket, track, p.candidate.coordinates]);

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
      <div className="absolute left-3 right-3 top-3 z-[700] mx-auto max-w-xl overflow-hidden rounded-xl bg-[#0b8043] text-white shadow-lg sm:left-4 sm:right-auto sm:mx-0 sm:w-[420px]">
        <div className="flex items-center gap-4 px-4 py-3">
          <span className="shrink-0">{arrived ? <Anchor className="h-8 w-8" /> : next ? <EventIcon kind={next.kind} /> : <ArrowUp className="h-8 w-8" />}</span>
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
          <div className="bg-[#0a6e3a] px-4 py-1.5 text-sm">{transiting.length ? `Transiting ${transiting.join(', ')}` : events[0]?.text}</div>
        )}
      </div>

      {/* Simulation label */}
      <div className="absolute right-3 top-3 z-[700] rounded-full bg-[#fef7e0] px-3 py-1.5 text-[12px] font-medium text-[#b06000] shadow-md">
        Voyage simulation: not live vessel tracking (no AIS feed)
      </div>

      {!follow && (
        <button type="button" onClick={() => setFollow(true)} className="absolute bottom-40 left-1/2 z-[700] flex -translate-x-1/2 items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-medium text-gblue shadow-lg sm:bottom-36">
          <LocateFixed className="h-4 w-4" /> Re-center
        </button>
      )}

      {/* Bottom bar */}
      <div className="absolute inset-x-0 bottom-0 z-[700] rounded-t-2xl bg-white px-4 pb-3 pt-3 shadow-[0_-2px_12px_rgba(0,0,0,0.2)] sm:inset-x-auto sm:bottom-4 sm:left-1/2 sm:w-[720px] sm:-translate-x-1/2 sm:rounded-2xl">
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => (arrived ? (scrub(0), setPlaying(true)) : setPlaying(!playing))}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gblue text-white shadow hover:bg-gblue-dark" aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? <Pause className="h-5 w-5 fill-white" /> : <Play className="h-5 w-5 fill-white" />}
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="text-xl font-medium text-ggreen">{fmtHours(Math.max(0, totalH - elapsedH))}</span>
              <span className="text-sm text-gsub">{fmtNm(track.totalKm - km)} left</span>
              <span className="text-sm text-gsub">ETA {eta.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
            </div>
            <div className="truncate text-xs text-gsub">
              Elapsed {fmtHours(elapsedH)} · {fmtLat(pos.lat)} {fmtLon(pos.lon)} · course {Math.round(course).toString().padStart(3, '0')}° · {p.speedKn} kn ({p.speedSource})
            </div>
          </div>
          <select value={mult} onChange={(e) => setMult(Number(e.target.value))} className="h-9 rounded-full border border-[#dadce0] bg-white px-2 text-sm text-gtext" aria-label="Simulation speed">
            {MULTIPLIERS.map((m) => <option key={m} value={m}>{m.toLocaleString()}×</option>)}
          </select>
          <button type="button" onClick={p.onExit} className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-[#d93025] px-4 text-sm font-medium text-white hover:bg-[#b3261e]">
            <X className="h-4 w-4" /> Exit
          </button>
        </div>
        <div className="relative mt-2">
          <input type="range" min={0} max={track.totalKm} step={track.totalKm / 2000 || 1} value={km} onChange={(e) => scrub(Number(e.target.value))} className="w-full accent-[#1a73e8]" aria-label="Voyage timeline" />
          <div className="pointer-events-none absolute inset-x-0 top-0 h-full">
            {events.filter((e) => e.kind !== 'depart' && e.kind !== 'arrive').map((e, i) => (
              <span key={i} title={e.text} className="absolute top-[3px] h-2.5 w-0.5 bg-[#0b8043]" style={{ left: `${(e.km / track.totalKm) * 100}%` }} />
            ))}
          </div>
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-gsub">
          <span>Departure {departure.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{p.departureIso ? '' : ' (simulation start)'}</span>
          {p.etaFromEvaluateIso && <span>Evaluate ETA {new Date(p.etaFromEvaluateIso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
        </div>
      </div>
    </>
  );
};
