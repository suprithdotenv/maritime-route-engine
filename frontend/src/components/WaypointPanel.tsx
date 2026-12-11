import React from 'react';
import { ArrowDown, ArrowUp, Info, MousePointerClick, X } from 'lucide-react';
import type { LonLat } from '../types';
import { fmtCoord } from '../lib/geo';

interface Props {
  waypoints: LonLat[];
  onChange: (w: LonLat[]) => void;
  adding: boolean;
  onToggleAdding: () => void;
}

/** Ordered mandatory waypoints, sent as `waypoints` in route and reroute requests. */
export const WaypointPanel: React.FC<Props> = ({ waypoints, onChange, adding, onToggleAdding }) => {
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= waypoints.length) return;
    const next = [...waypoints];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  return (
    <div className="space-y-3">
      <p className="text-[11px] leading-snug text-slate-400">
        Mandatory waypoints are visited in order between origin and destination. Each one is snapped to navigable
        water by the engine; one inside an active exclusion zone makes the request infeasible.
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onToggleAdding}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${
            adding ? 'bg-cyan-600 text-white' : 'border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
          }`}
        >
          <MousePointerClick className="h-3.5 w-3.5" />
          {adding ? 'Adding — click the map (click to stop)' : 'Add waypoints on map'}
        </button>
        {waypoints.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="rounded-md border border-slate-700 px-2 text-xs text-slate-300 hover:bg-slate-800"
            title="Remove all waypoints"
          >
            Clear
          </button>
        )}
      </div>

      {waypoints.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-700 p-3 text-center text-[11px] text-slate-500">
          No mandatory waypoints.
        </div>
      ) : (
        <ol className="space-y-1">
          {waypoints.map((w, i) => (
            <li key={`${w.lon},${w.lat},${i}`} className="flex items-center gap-2 rounded-md bg-slate-950/60 px-2 py-1 text-xs">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500 text-[10px] font-bold text-white">
                {i + 1}
              </span>
              <span className="flex-1 truncate text-slate-300">{fmtCoord(w)}</span>
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="text-slate-400 hover:text-white disabled:opacity-30" aria-label="Move up">
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === waypoints.length - 1} className="text-slate-400 hover:text-white disabled:opacity-30" aria-label="Move down">
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={() => onChange(waypoints.filter((_, k) => k !== i))} className="text-slate-400 hover:text-rose-400" aria-label="Remove waypoint">
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ol>
      )}
      {waypoints.length > 0 && (
        <p className="flex items-center gap-1 text-[10px] text-slate-500">
          <Info className="h-3 w-3" /> The backend currently accepts at most 10 waypoints per request (server setting; not exposed by the API).
        </p>
      )}
    </div>
  );
};
