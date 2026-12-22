import React, { useState } from 'react';
import { Crosshair, Loader2, RotateCcw } from 'lucide-react';
import type { Candidate, LonLat } from '../../../types';
import type { ApiError } from '../../../services/api';
import { ErrorAlert } from '../../common/ErrorAlert';
import { fmtCoord } from '../../../lib/geo';

interface Props {
  candidate: Candidate;
  routeSetId: string | null;
  position: LonLat | null;
  picking: boolean;
  onTogglePick: () => void;
  onPlaceAlongRoute: (fraction: number) => void;
  speedKn: string;
  onSpeedChange: (v: string) => void;
  onSubmit: () => void;
  loading: boolean;
  error: ApiError | null;
  onDismissError: () => void;
  engineReady: boolean;
}

/** Reroute from a current position (POST /api/v1/routes/reroute) against the selected candidate. */
export const ReroutePanel: React.FC<Props> = (p) => {
  const [pct, setPct] = useState(30);
  const speed = Number(p.speedKn);
  const speedInvalid = p.speedKn !== '' && (!(speed > 0) || speed > 40);
  if (!p.routeSetId) return <p className="text-xs text-gsub">This result was not persisted, so it cannot be used for rerouting.</p>;

  return (
    <div className="space-y-2.5 text-xs text-gsub">
      <p>Recompute from the vessel’s current position to the destination under the zones in force now, and compare with the remaining part of “{p.candidate.label}”.</p>
      <div className="flex items-center gap-2">
        <input type="range" min={0} max={100} value={pct} onChange={(e) => setPct(Number(e.target.value))} className="flex-1 accent-[#1a73e8]" aria-label="Position along selected route (percent)" />
        <button type="button" onClick={() => p.onPlaceAlongRoute(pct / 100)} className="whitespace-nowrap rounded-full border border-[#dadce0] px-3 py-1 text-xs text-gtext hover:bg-[#f1f3f4]">
          Place at {pct}%
        </button>
        <button type="button" onClick={p.onTogglePick} className={`flex items-center gap-1 rounded-full px-3 py-1 text-xs ${p.picking ? 'bg-gblue text-white' : 'border border-[#dadce0] text-gtext hover:bg-[#f1f3f4]'}`}>
          <Crosshair className="h-3.5 w-3.5" /> {p.picking ? 'Click map…' : 'On map'}
        </button>
      </div>
      <div className="rounded-md bg-[#f8f9fa] px-2 py-1.5 text-gtext">Current position: {p.position ? fmtCoord(p.position) : <span className="text-gsub">not set</span>}</div>
      <label className="block">
        Speed through water (kn, optional — enables delay estimate)
        <input type="number" min={0.1} max={40} step={0.5} value={p.speedKn} onChange={(e) => p.onSpeedChange(e.target.value)} placeholder="e.g. 14"
          className="mt-1 h-9 w-full rounded-md border border-[#dadce0] px-2 text-sm text-gtext focus:border-gblue focus:outline-none" />
      </label>
      {speedInvalid && <p className="text-[#d93025]">Speed must be greater than 0 and at most 40 kn.</p>}
      <ErrorAlert error={p.error} onDismiss={p.onDismissError} />
      <button
        type="button"
        onClick={p.onSubmit}
        disabled={!p.engineReady || !p.position || p.loading || speedInvalid}
        className="flex h-9 items-center gap-1.5 rounded-full border border-[#dadce0] px-4 text-sm font-medium text-gblue hover:bg-[#f1f3f4] disabled:opacity-40"
      >
        {p.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Reroute from here
      </button>
    </div>
  );
};
