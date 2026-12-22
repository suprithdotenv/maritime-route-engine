import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, MoreVertical, Plus, Ship, X } from 'lucide-react';
import type { Endpoint, MapMode } from '../../../types';
import { PortField } from './PortField';
import { Chip } from '../../common/Chip';

export interface RouteOptions {
  maxAlternatives: number;
  refinementLevel: number;
  avoidZones: boolean;
}

interface Props {
  origin: Endpoint | null;
  destination: Endpoint | null;
  stops: (Endpoint | null)[];
  onOrigin: (e: Endpoint) => void;
  onDestination: (e: Endpoint) => void;
  onStops: (s: (Endpoint | null)[]) => void;
  onSwap: () => void;
  mode: MapMode;
  onPick: (target: 'origin' | 'destination' | number) => void;
  maxStops: number;
  options: RouteOptions;
  onOptions: (o: RouteOptions) => void;
  zonesInForce: number;
  onClose: () => void;
  onOpenZones: () => void;
}

const Dot: React.FC<{ kind: 'origin' | 'dest' | number }> = ({ kind }) =>
  kind === 'origin' ? (
    <span className="h-3.5 w-3.5 rounded-full border-[3px] border-gtext bg-white" />
  ) : kind === 'dest' ? (
    <svg width="14" height="20" viewBox="0 0 27 43"><path d="M13.5 0C6 0 0 6 0 13.5 0 23.6 13.5 43 13.5 43S27 23.6 27 13.5C27 6 21 0 13.5 0z" fill="#ea4335" /><circle cx="13.5" cy="13.5" r="5" fill="#a50e0e" /></svg>
  ) : (
    <span className="flex h-4 w-4 items-center justify-center rounded-full border-2 border-gtext bg-white text-[9px] font-bold">{kind + 1}</span>
  );

/** Google-style origin → (stops) → destination card with options chips. */
export const DirectionsForm: React.FC<Props> = (p) => {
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

  return (
    <div className="space-y-3 px-4 pb-3 pt-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          <span className="flex h-9 items-center gap-1.5 rounded-full bg-[#e8f0fe] px-3 text-[13px] font-medium text-[#1967d2]">
            <Ship className="h-4 w-4" /> Sea route
          </span>
        </div>
        <button type="button" onClick={p.onClose} className="flex h-9 w-9 items-center justify-center rounded-full text-gsub hover:bg-[#f1f3f4]" aria-label="Close directions" title="Close directions">
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex items-stretch gap-2">
        <div className="flex-1 space-y-2">
          <div className="flex items-center gap-3">
            <span className="flex w-5 justify-center"><Dot kind="origin" /></span>
            <div className="flex-1">
              <PortField value={p.origin} placeholder="Choose starting port" onChange={p.onOrigin} onChooseOnMap={() => p.onPick('origin')} picking={pickTarget === 'origin'} />
            </div>
          </div>
          {p.stops.map((s, i) => (
            <div key={i} className="flex items-center gap-3">
              <span className="flex w-5 justify-center"><Dot kind={i} /></span>
              <div className="flex-1">
                <PortField
                  value={s}
                  placeholder={`Mandatory stop ${i + 1} (port or map)`}
                  onChange={(e) => p.onStops(p.stops.map((x, k) => (k === i ? e : x)))}
                  onChooseOnMap={() => p.onPick(i)}
                  picking={pickTarget === i}
                  autoFocus={!s}
                />
              </div>
              <div className="flex flex-col">
                <button type="button" onClick={() => moveStop(i, -1)} disabled={i === 0} className="text-gsub hover:text-gtext disabled:opacity-30" aria-label="Move stop up"><ArrowUp className="h-3.5 w-3.5" /></button>
                <button type="button" onClick={() => moveStop(i, 1)} disabled={i === p.stops.length - 1} className="text-gsub hover:text-gtext disabled:opacity-30" aria-label="Move stop down"><ArrowDown className="h-3.5 w-3.5" /></button>
              </div>
              <button type="button" onClick={() => p.onStops(p.stops.filter((_, k) => k !== i))} className="text-gsub hover:text-gtext" aria-label="Remove stop"><X className="h-4 w-4" /></button>
            </div>
          ))}
          <div className="flex items-center gap-3">
            <span className="flex w-5 justify-center"><Dot kind="dest" /></span>
            <div className="flex-1">
              <PortField value={p.destination} placeholder="Choose destination port" onChange={p.onDestination} onChooseOnMap={() => p.onPick('destination')} picking={pickTarget === 'destination'} />
            </div>
          </div>
        </div>
        {p.stops.length === 0 ? (
          <button type="button" onClick={p.onSwap} className="flex w-9 items-center justify-center self-center rounded-full text-gsub hover:bg-[#f1f3f4]" title="Reverse origin and destination" aria-label="Swap origin and destination">
            <ArrowUpDown className="h-5 w-5" />
          </button>
        ) : (
          <span className="flex w-9 items-center justify-center text-gray-300"><MoreVertical className="h-5 w-5" /></span>
        )}
      </div>

      <button
        type="button"
        onClick={() => p.onStops([...p.stops, null])}
        disabled={p.stops.length >= p.maxStops}
        className="ml-8 flex items-center gap-2 rounded-full px-2 py-1 text-sm text-gtext hover:bg-[#f1f3f4] disabled:opacity-40"
        title={p.stops.length >= p.maxStops ? `At most ${p.maxStops} stops (GET /api/v1/meta)` : 'Add a mandatory waypoint'}
      >
        <span className="flex h-5 w-5 items-center justify-center rounded-full border border-gsub"><Plus className="h-3.5 w-3.5" /></span>
        Add stop
      </button>

      <div className="flex flex-wrap gap-2">
        {[1, 2, 3].map((n) => (
          <Chip key={n} active={o.maxAlternatives === n} onClick={() => set({ maxAlternatives: n })} title="max_alternatives">
            {n === 1 ? '1 route' : `Up to ${n} routes`}
          </Chip>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {([[1, 'Fast'], [2, 'Finer'], [3, 'Finest']] as const).map(([lvl, label]) => (
          <Chip key={lvl} active={o.refinementLevel === lvl} onClick={() => set({ refinementLevel: lvl })} title={`refinement_level ${lvl}`}>
            {label} geometry
          </Chip>
        ))}
        <Chip active={o.avoidZones} onClick={() => set({ avoidZones: !o.avoidZones })} title="constraints.use_saved_zones">
          Avoid exclusion zones ({p.zonesInForce})
        </Chip>
        <Chip onClick={p.onOpenZones}>Manage zones…</Chip>
      </div>
    </div>
  );
};
