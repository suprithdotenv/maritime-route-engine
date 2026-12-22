import React, { useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, Loader2, Plus, RotateCcw, Route as RouteIcon, SlidersHorizontal, X } from 'lucide-react';
import type { Endpoint, MapMode } from '../../../types';
import { PortField } from './PortField';

export interface RouteOptions {
  maxAlternatives: number;
  refinementLevel: number;
  avoidZones: boolean;
}

interface Props {
  origin: Endpoint | null;
  destination: Endpoint | null;
  stops: (Endpoint | null)[];
  onOrigin: (e: Endpoint | null) => void;
  onDestination: (e: Endpoint | null) => void;
  onStops: (s: (Endpoint | null)[]) => void;
  onSwap: () => void;
  mode: MapMode;
  onPick: (target: 'origin' | 'destination' | number) => void;
  maxStops: number;
  options: RouteOptions;
  onOptions: (o: RouteOptions) => void;
  zonesInForce: number;
  onOpenZones: () => void;
  onCalculate: () => void;
  onReset: () => void;
  calculating: boolean;
  engineReady: boolean;
  engineNote: string | null;
  hasResult: boolean;
  stale: boolean;
}

const Marker: React.FC<{ kind: 'origin' | 'dest' | number }> = ({ kind }) =>
  kind === 'origin' ? (
    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-ink text-[10px] font-bold text-abyss">A</span>
  ) : kind === 'dest' ? (
    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent text-[10px] font-bold text-abyss">B</span>
  ) : (
    <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full border-[1.5px] border-ink text-[9px] font-bold text-ink">{kind + 1}</span>
  );

function Segmented<T extends number>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div>
      <div className="mb-1.5 text-xs text-muted">{label}</div>
      <div className="grid rounded-lg border border-line bg-abyss/50 p-0.5" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} role="radiogroup" aria-label={label}>
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={`h-8 rounded-md text-[13px] font-medium transition-colors ${value === v ? 'bg-raised text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

const sameSpot = (a: Endpoint | null, b: Endpoint | null) => !!a && !!b && Math.abs(a.lon - b.lon) < 1e-4 && Math.abs(a.lat - b.lat) < 1e-4;

/** Origin → (stops) → destination, route options (collapsed by default) and the calculate action. */
export const DirectionsForm: React.FC<Props> = (p) => {
  const [advanced, setAdvanced] = useState(false);
  const pickTarget = p.mode.kind === 'pick' ? p.mode.target : null;
  const moveStop = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= p.stops.length) return;
    const next = [...p.stops];
    [next[i], next[j]] = [next[j], next[i]];
    p.onStops(next);
  };
  const o = p.options;
  const set = (patch: Partial<RouteOptions>) => p.onOptions({ ...o, ...patch });
  const same = sameSpot(p.origin, p.destination) && p.stops.every((s) => !s);
  const emptyStop = p.stops.some((s) => !s);
  const canCalc = !!p.origin && !!p.destination && !same && !emptyStop && p.engineReady && !p.calculating;
  const hint = !p.origin ? 'Choose an origin to begin.' : !p.destination ? 'Now choose a destination.' : same ? null
    : emptyStop ? 'Fill in or remove the empty stop.' : !p.engineReady ? p.engineNote : null;
  const levelName = ['', 'Standard', 'Fine', 'Finest'][o.refinementLevel] ?? `Level ${o.refinementLevel}`;

  return (
    <form
      className="space-y-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canCalc) p.onCalculate();
      }}
    >
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold text-ink">Plan a sea route</h2>
        {(p.origin || p.destination || p.stops.length > 0) && (
          <button type="button" onClick={p.onReset} className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-muted transition-colors hover:bg-white/5 hover:text-ink">
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </button>
        )}
      </div>

      <div className="flex items-stretch gap-2">
        <div className="min-w-0 flex-1 space-y-2">
          <PortField label="Origin" value={p.origin} placeholder="From: port, place or coordinates" onChange={p.onOrigin} onClear={() => p.onOrigin(null)}
            onChooseOnMap={() => p.onPick('origin')} picking={pickTarget === 'origin'} marker={<Marker kind="origin" />} />
          {p.stops.map((s, i) => (
            <div key={i} className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <PortField
                  label={`Stop ${i + 1}`}
                  value={s}
                  placeholder={`Stop ${i + 1}`}
                  onChange={(e) => p.onStops(p.stops.map((x, k) => (k === i ? e : x)))}
                  onChooseOnMap={() => p.onPick(i)}
                  picking={pickTarget === i}
                  autoFocus={!s}
                  marker={<Marker kind={i} />}
                />
              </div>
              <div className="flex flex-col">
                <button type="button" onClick={() => moveStop(i, -1)} disabled={i === 0} className="rounded p-0.5 text-muted hover:text-ink disabled:opacity-25" aria-label={`Move stop ${i + 1} up`}><ArrowUp className="h-3.5 w-3.5" /></button>
                <button type="button" onClick={() => moveStop(i, 1)} disabled={i === p.stops.length - 1} className="rounded p-0.5 text-muted hover:text-ink disabled:opacity-25" aria-label={`Move stop ${i + 1} down`}><ArrowDown className="h-3.5 w-3.5" /></button>
              </div>
              <button type="button" onClick={() => p.onStops(p.stops.filter((_, k) => k !== i))} className="rounded p-1 text-muted hover:text-ink" aria-label={`Remove stop ${i + 1}`}><X className="h-4 w-4" /></button>
            </div>
          ))}
          <PortField label="Destination" value={p.destination} placeholder="To: port, place or coordinates" onChange={p.onDestination} onClear={() => p.onDestination(null)}
            onChooseOnMap={() => p.onPick('destination')} picking={pickTarget === 'destination'} marker={<Marker kind="dest" />}
            invalid={same ? 'Origin and destination are the same point.' : null} />
        </div>
        {p.stops.length === 0 && (
          <button type="button" onClick={p.onSwap} disabled={!p.origin && !p.destination}
            className="flex w-9 items-center justify-center self-center rounded-lg text-muted transition-colors hover:bg-white/5 hover:text-ink disabled:opacity-30"
            title="Swap origin and destination" aria-label="Swap origin and destination">
            <ArrowUpDown className="h-[18px] w-[18px]" />
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => p.onStops([...p.stops, null])}
        disabled={p.stops.length >= p.maxStops}
        className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-[13px] text-muted transition-colors hover:text-ink disabled:opacity-40"
        title={p.stops.length >= p.maxStops ? `At most ${p.maxStops} stops` : 'Add an intermediate stop the route must pass through'}
      >
        <Plus className="h-4 w-4" /> Add stop
      </button>

      {/* Route options */}
      <div className="rounded-xl border border-line bg-abyss/30">
        <button type="button" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}
          className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left">
          <SlidersHorizontal className="h-4 w-4 shrink-0 text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-ink">Route options</span>
            <span className="block truncate text-xs text-muted">
              {o.maxAlternatives === 1 ? '1 route' : `Up to ${o.maxAlternatives} routes`} · {levelName} detail · {o.avoidZones ? `avoiding ${p.zonesInForce} zone${p.zonesInForce === 1 ? '' : 's'}` : 'zones ignored'}
            </span>
          </span>
          <ChevronDown className={`h-4 w-4 text-muted transition-transform ${advanced ? 'rotate-180' : ''}`} />
        </button>
        {advanced && (
          <div className="fade-in space-y-4 border-t border-line px-3.5 pb-4 pt-3.5">
            <Segmented label="Alternatives" value={o.maxAlternatives} onChange={(v) => set({ maxAlternatives: v })} options={[[1, '1'], [2, '2'], [3, '3']] as const} />
            <Segmented label="Coastal detail (refinement level)" value={o.refinementLevel} onChange={(v) => set({ refinementLevel: v })}
              options={[[1, 'Standard'], [2, 'Fine'], [3, 'Finest']] as const} />
            <p className="-mt-2 text-[11px] leading-relaxed text-faint">Finer detail follows coastlines more closely and takes longer to compute.</p>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" checked={o.avoidZones} onChange={(e) => set({ avoidZones: e.target.checked })} className="mt-0.5 h-4 w-4 accent-[#5ed3e6]" />
              <span className="text-[13px] text-ink">
                Avoid exclusion zones <span className="text-muted">({p.zonesInForce} in force)</span>
                <button type="button" onClick={p.onOpenZones} className="ml-2 text-xs text-accent hover:underline">Manage zones</button>
              </span>
            </label>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <button
          type="submit"
          disabled={!canCalc}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-[15px] font-semibold text-abyss shadow-[0_8px_24px_-10px_rgba(94,211,230,0.7)] transition-all hover:bg-accent-strong disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-faint disabled:shadow-none"
        >
          {p.calculating ? <><Loader2 className="h-4 w-4 animate-spin" /> Calculating…</> : <><RouteIcon className="h-4 w-4" /> {p.hasResult ? (p.stale ? 'Recalculate route' : 'Calculate again') : 'Calculate route'}</>}
        </button>
        {hint && <p className="text-center text-xs text-muted" aria-live="polite">{hint}</p>}
      </div>
    </form>
  );
};
