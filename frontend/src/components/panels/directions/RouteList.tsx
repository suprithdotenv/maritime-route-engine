import React, { useEffect, useState } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, RefreshCw, XCircle } from 'lucide-react';
import type { Candidate, CandidateSetResponse, EvaluateResponse, ValidationResponse } from '../../../types';
import type { ApiError } from '../../../services/api';
import { ErrorAlert } from '../../common/ErrorAlert';
import { RouteCard } from './RouteCard';
import { fmtKm } from '../../../lib/format';

interface Props {
  result: CandidateSetResponse | null;
  kind: 'candidates' | 'reroute';
  loading: { since: number; label: string } | null;
  error: ApiError | null;
  onDismissError: () => void;
  stale: boolean;
  onRefresh: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  evaluation: EvaluateResponse | null;
  onStart: (c: Candidate) => void;
  onValidate: (c: Candidate) => Promise<ValidationResponse>;
  engineReady: boolean;
  zoneName: (id: string) => string;
  evaluateSlot: React.ReactNode;
  rerouteSlot: (c: Candidate) => React.ReactNode;
}

/** Progress message with elapsed seconds — long ocean crossings take up to ~40 s. */
const Progress: React.FC<{ since: number; label: string }> = ({ since, label }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <div className="space-y-3 px-4 py-4">
      <div className="h-1 overflow-hidden rounded-full bg-[#e8f0fe]"><div className="indeterminate h-full w-1/3 rounded-full bg-gblue" /></div>
      <p className="text-sm text-gtext">{label} <span className="text-gsub">· {s} s</span></p>
      <p className="text-xs text-gsub">Long ocean crossings can take up to ~40 s. Every candidate is validated segment by segment against water polygons and the zones in force.</p>
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-2 border-b border-gray-100 pb-3">
          <div className="skeleton h-4 w-2/3" />
          <div className="skeleton h-3 w-1/2" />
          <div className="skeleton h-3 w-1/3" />
        </div>
      ))}
    </div>
  );
};

export const RouteList: React.FC<Props> = (p) => {
  const r = p.result;
  const shortestKm = r?.candidates.length ? Math.min(...r.candidates.map((c) => c.distance_km)) : 0;
  const cmp = r?.comparison;
  const applied = r?.constraints?.applied_zones ?? [];

  return (
    <div className="border-t-8 border-[#f1f3f4]">
      {p.loading && <Progress since={p.loading.since} label={p.loading.label} />}
      {p.error && <div className="px-4 py-3"><ErrorAlert error={p.error} onDismiss={p.onDismissError} /></div>}

      {r && !p.loading && (
        <>
          {p.stale && (
            <div className="flex items-center gap-2 border-b border-gray-200 bg-[#fef7e0] px-4 py-2 text-xs text-gtext">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#b06000]" />
              <span className="flex-1">Inputs or exclusion zones changed since these routes were computed.</span>
              <button type="button" onClick={p.onRefresh} className="flex items-center gap-1 font-medium text-gblue hover:underline"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
            </div>
          )}

          {r.status === 'no_feasible_route' && (
            <div className="m-4 space-y-1 rounded-lg border border-[#f6aea9] bg-[#fce8e6] p-3 text-sm text-[#a50e0e]">
              <div className="flex items-center gap-2 font-medium"><AlertOctagon className="h-4 w-4" /> No feasible sea route
                {r.reason_code && <span className="rounded bg-white/70 px-1.5 font-mono text-[11px]">{r.reason_code}</span>}
              </div>
              {r.message && <p className="text-xs">{r.message}</p>}
            </div>
          )}

          {p.kind === 'reroute' && cmp && (
            <div className="space-y-1 border-b border-gray-200 bg-[#e8f0fe]/50 px-4 py-3 text-xs text-gtext">
              <div className="text-sm font-medium">Reroute comparison</div>
              {!cmp.previous_route_provided ? <p className="text-gsub">No previous route was available for comparison.</p> : (
                <>
                  <p className={`flex items-center gap-1 ${cmp.previous_route_still_valid ? 'text-ggreen' : 'text-[#d93025]'}`}>
                    {cmp.previous_route_still_valid ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                    {cmp.previous_route_still_valid ? 'Remaining previous route is still valid.' : 'Remaining previous route is no longer valid.'}
                  </p>
                  {cmp.reason && <p>{cmp.reason}</p>}
                  {!!cmp.affected_zone_ids?.length && <p>Affected zones: {cmp.affected_zone_ids.map(p.zoneName).join(', ')}</p>}
                  {typeof cmp.previous_distance_km === 'number' && <p className="text-gsub">Remaining previous route: {fmtKm(cmp.previous_distance_km)}</p>}
                </>
              )}
            </div>
          )}

          {r.candidates.length > 0 && p.evaluateSlot}

          <ul>
            {r.candidates.map((c) => (
              <RouteCard
                key={c.id}
                c={c}
                result={r}
                selected={c.id === p.selectedId}
                onSelect={() => p.onSelect(c.id)}
                shortestKm={shortestKm}
                evaluation={p.evaluation?.evaluations.find((e) => e.candidate_id === c.id)}
                departureIso={p.evaluation?.departure_time}
                rerouteDelta={cmp?.candidates?.find((d) => d.candidate_id === c.id)}
                onStart={() => p.onStart(c)}
                onValidate={p.onValidate}
                engineReady={p.engineReady}
                zoneName={p.zoneName}
              >
                {p.rerouteSlot(c)}
              </RouteCard>
            ))}
          </ul>

          <div className="space-y-2 px-4 py-3 text-xs text-gsub">
            {r.fewer_alternatives_reason && (
              <p className="flex gap-1.5"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gblue" />{r.fewer_alternatives_reason}</p>
            )}
            {r.rejected.length > 0 && (
              <details open={!!r.fewer_alternatives_reason || r.status === 'no_feasible_route'}>
                <summary className="cursor-pointer text-gtext">Alternatives not shown ({r.rejected.length})</summary>
                <ul className="mt-1 space-y-1">
                  {r.rejected.map((x, i) => (
                    <li key={i}><span className="text-gtext">{x.label ?? x.strategy}</span>{x.reason_code && <span className="ml-1 font-mono text-[10px]">{x.reason_code}</span>}{x.reason && <span className="block">{x.reason}</span>}</li>
                  ))}
                </ul>
              </details>
            )}
            {r.warnings.length > 0 && (
              <ul className="space-y-1 text-[#b06000]">{r.warnings.map((w, i) => <li key={i} className="flex gap-1"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</li>)}</ul>
            )}
            <p>
              {applied.length ? `Avoiding ${applied.length} exclusion zone(s): ${applied.map((z) => z.name).join(', ')}.` : 'No exclusion zones applied to this request.'}
              {r.timings_ms?.total_ms ? ` Computed in ${(r.timings_ms.total_ms / 1000).toFixed(1)} s.` : ''}
            </p>
            {r.status === 'no_feasible_route' && r.data_limitations.length > 0 && (
              <ul className="list-disc pl-4">{r.data_limitations.map((d, i) => <li key={i}>{d}</li>)}</ul>
            )}
          </div>
        </>
      )}
    </div>
  );
};
