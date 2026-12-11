import React, { useState } from 'react';
import { Crosshair, Loader2, Navigation } from 'lucide-react';
import type { Candidate, LonLat } from '../types';
import type { ApiError } from '../services/api';
import { ErrorAlert } from './ErrorAlert';
import { fmtCoord } from '../lib/geo';

interface Props {
  candidate: Candidate | null;
  routeSetId: string | null;
  position: LonLat | null;
  picking: boolean;
  onTogglePick: () => void;
  onPlaceAlongRoute: (fraction: number) => void;
  speedKn: string;
  onSpeedChange: (v: string) => void;
  waypointCount: number;
  onSubmit: () => void;
  loading: boolean;
  error: ApiError | null;
  onDismissError: () => void;
  engineReady: boolean;
}

/** Reroute from a current position (POST /api/v1/routes/reroute) against the selected candidate. */
export const ReroutePanel: React.FC<Props> = (p) => {
  const [pct, setPct] = useState(30);
  const canUse = !!p.candidate && !!p.routeSetId;
  const speed = Number(p.speedKn);
  const speedInvalid = p.speedKn !== '' && (!(speed > 0) || speed > 40);

  if (!canUse) {
    return (
      <p className="text-[11px] text-slate-500">
        Compute route candidates and select one to enable rerouting. (The selected candidate must come from a persisted route set.)
      </p>
    );
  }

  return (
    <div className="space-y-2.5 text-xs">
      <p className="text-[11px] text-slate-400">
        Compares new candidates from the vessel’s current position with <span className="text-slate-200">{p.candidate!.label}</span> under the
        currently saved zones.
      </p>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-slate-400">Current position</span>
          <button type="button" onClick={p.onTogglePick} className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${p.picking ? 'bg-cyan-600 text-white' : 'text-cyan-400 hover:bg-slate-800'}`}>
            <Crosshair className="h-3 w-3" /> {p.picking ? 'Click the map…' : 'Pick on map'}
          </button>
        </div>
        <div className="flex items-center gap-2">
          <input type="range" min={0} max={100} value={pct} onChange={(e) => setPct(Number(e.target.value))} className="flex-1 accent-cyan-500" aria-label="Position along selected route (percent)" />
          <button type="button" onClick={() => p.onPlaceAlongRoute(pct / 100)} className="whitespace-nowrap rounded border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800">
            Place at {pct}% of route
          </button>
        </div>
        <div className="rounded-md bg-slate-950/60 px-2 py-1 text-[11px] text-slate-300">
          {p.position ? fmtCoord(p.position) : <span className="text-slate-500">Not set</span>}
        </div>
      </div>

      <label className="block text-[11px] text-slate-400">
        Speed through water (kn, optional — enables delay estimate)
        <input
          type="number"
          min={0.1}
          max={40}
          step={0.5}
          value={p.speedKn}
          onChange={(e) => p.onSpeedChange(e.target.value)}
          placeholder="e.g. 14"
          className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
        />
      </label>
      {speedInvalid && <p className="text-[10px] text-rose-300">Speed must be greater than 0 and at most 40 kn.</p>}
      {p.waypointCount > 0 && (
        <p className="text-[10px] text-slate-500">
          The {p.waypointCount} mandatory waypoint(s) in the Waypoints tab are sent too — remove the ones already passed.
        </p>
      )}

      <ErrorAlert error={p.error} onDismiss={p.onDismissError} />

      <button
        type="button"
        onClick={p.onSubmit}
        disabled={!p.engineReady || !p.position || p.loading || speedInvalid}
        className="flex w-full items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {p.loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Navigation className="h-3.5 w-3.5" />}
        Reroute from current position
      </button>
      {!p.engineReady && <p className="text-[10px] text-amber-300">Routing engine not ready.</p>}
    </div>
  );
};
