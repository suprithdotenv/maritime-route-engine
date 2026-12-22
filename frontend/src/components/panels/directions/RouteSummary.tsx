import React from 'react';
import { CheckCircle2, Clock3, GitBranch, Waypoints, XCircle } from 'lucide-react';
import type { Candidate, CandidateSetResponse, Endpoint } from '../../../types';
import { fmtKm } from '../../../lib/format';

interface Props {
  result: CandidateSetResponse;
  selected: Candidate | null;
  origin: Endpoint | null;
  destination: Endpoint | null;
  stops: Endpoint[];
}

/** Headline for the selected route: endpoints, distance, calculation time and chokepoints transited. */
export const RouteSummary: React.FC<Props> = ({ result, selected, origin, destination, stops }) => {
  const total = result.timings_ms?.total_ms;
  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink text-[10px] font-bold text-abyss">A</span>
        <span className="min-w-0 truncate text-ink" title={origin?.label}>{origin?.label ?? 'Origin'}</span>
        <span className="shrink-0 text-faint">→</span>
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-bold text-abyss">B</span>
        <span className="min-w-0 truncate text-ink" title={destination?.label}>{destination?.label ?? 'Destination'}</span>
      </div>
      {selected ? (
        <>
          <div className="flex items-end justify-between gap-3">
            <div>
              <div className="tabular text-[34px] font-semibold leading-none tracking-tight text-ink">
                {selected.distance_nm.toLocaleString(undefined, { maximumFractionDigits: 0 })}<span className="ml-1.5 text-base font-medium text-muted">nm</span>
              </div>
              <div className="tabular mt-1.5 text-xs text-muted">{fmtKm(selected.distance_km)} · {selected.label}</div>
            </div>
            <div className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${selected.validation.is_valid ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
              {selected.validation.is_valid ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
              {selected.validation.is_valid ? 'Land-checked' : 'Failed checks'}
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-line bg-line text-center">
            <div className="bg-panel px-2 py-2.5">
              <dt className="flex items-center justify-center gap-1 text-[10.5px] uppercase tracking-wide text-faint"><GitBranch className="h-3 w-3" /> Routes</dt>
              <dd className="tabular mt-0.5 text-sm font-medium text-ink">{result.candidates.length}</dd>
            </div>
            <div className="bg-panel px-2 py-2.5">
              <dt className="flex items-center justify-center gap-1 text-[10.5px] uppercase tracking-wide text-faint"><Waypoints className="h-3 w-3" /> Legs</dt>
              <dd className="tabular mt-0.5 text-sm font-medium text-ink">{selected.legs.length}{stops.length ? ` (${stops.length} stop${stops.length > 1 ? 's' : ''})` : ''}</dd>
            </div>
            <div className="bg-panel px-2 py-2.5">
              <dt className="flex items-center justify-center gap-1 text-[10.5px] uppercase tracking-wide text-faint"><Clock3 className="h-3 w-3" /> Computed</dt>
              <dd className="tabular mt-0.5 text-sm font-medium text-ink">{typeof total === 'number' ? `${(total / 1000).toFixed(1)} s` : '—'}</dd>
            </div>
          </dl>
          <div>
            <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-faint">Chokepoints transited</div>
            {selected.traversed_passages.length ? (
              <ol className="flex flex-wrap gap-1.5">
                {selected.traversed_passages.map((x, i) => (
                  <li key={x.id} className="flex items-center gap-1.5 rounded-lg border border-warn/25 bg-warn/[0.07] px-2 py-1 text-[12px] text-ink">
                    <span className="tabular text-[10px] text-warn">{i + 1}</span>{x.name}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-xs text-muted">None. This route stays in open water away from the modelled canals and straits.</p>
            )}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted">Select a route on the map or in the list.</p>
      )}
    </div>
  );
};
