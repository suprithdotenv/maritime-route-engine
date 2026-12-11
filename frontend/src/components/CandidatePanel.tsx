import React, { useState } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Info, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import type { Candidate, CandidateSetResponse, ValidationResponse, ZoneOut } from '../types';
import { ApiError, toApiError } from '../services/api';
import { ErrorAlert } from './ErrorAlert';
import { candidateColor, fmtKm, fmtNm, fmtSigned } from '../lib/format';
import { fmtCoord } from '../lib/geo';

interface Props {
  result: CandidateSetResponse;
  kind: 'candidates' | 'reroute';
  selectedId: string | null;
  onSelect: (id: string) => void;
  zones: ZoneOut[];
  stale: boolean;
  engineReady: boolean;
  onValidate: (c: Candidate) => Promise<ValidationResponse>;
}

const Section: React.FC<{ title: string; defaultOpen?: boolean; children: React.ReactNode; count?: number }> = ({ title, defaultOpen, children, count }) => {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <div className="border-t border-slate-800 pt-2">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-200">
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        {title}
        {count !== undefined && <span className="font-normal text-slate-500">({count})</span>}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
};

/** Comparison of up to three validated candidates plus the details returned with the route set. */
export const CandidatePanel: React.FC<Props> = ({ result, kind, selectedId, onSelect, zones, stale, engineReady, onValidate }) => {
  const zoneName = (id: string) => zones.find((z) => z.id === id)?.name ?? id;
  const shortestKm = result.candidates.length ? Math.min(...result.candidates.map((c) => c.distance_km)) : 0;
  const comparison = result.comparison;
  const deltaFor = (id: string) => comparison?.candidates?.find((d) => d.candidate_id === id);
  const applied = result.constraints?.applied_zones ?? [];
  const ignored = result.constraints?.ignored_zones ?? [];

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
        <span className="font-semibold text-slate-200">{kind === 'reroute' ? 'Reroute result' : 'Route candidates'}</span>
        <span>
          {result.returned_alternatives} of {result.requested_alternatives} requested
        </span>
        {result.route_set_id && <span className="font-mono text-[10px] text-slate-500" title="route_set_id">{result.route_set_id}</span>}
      </div>

      {stale && (
        <div className="flex items-start gap-2 rounded-md border border-amber-800/60 bg-amber-950/40 p-2 text-[11px] text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Inputs or exclusion zones changed after this result was computed. Recompute, or re-check a candidate against the current zones.
        </div>
      )}

      {result.status === 'no_feasible_route' && (
        <div className="space-y-1 rounded-lg border border-rose-800/70 bg-rose-950/50 p-3 text-rose-100">
          <div className="flex items-center gap-2 font-semibold">
            <AlertOctagon className="h-4 w-4 text-rose-400" /> No feasible route
            {result.reason_code && <span className="rounded bg-rose-900/80 px-1.5 py-0.5 font-mono text-[10px] font-normal">{result.reason_code}</span>}
          </div>
          {result.message && <p className="leading-snug">{result.message}</p>}
          {result.failure_details && Object.keys(result.failure_details).length > 0 && (
            <details className="text-rose-200/80">
              <summary className="cursor-pointer text-[11px]">Failure details</summary>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px]">{JSON.stringify(result.failure_details, null, 2)}</pre>
            </details>
          )}
        </div>
      )}

      {result.fewer_alternatives_reason && (
        <div className="flex items-start gap-2 rounded-md border border-slate-700 bg-slate-950/60 p-2 text-[11px] text-slate-300">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
          {result.fewer_alternatives_reason}
        </div>
      )}

      {result.rejected.length > 0 && (result.fewer_alternatives_reason || result.status === 'no_feasible_route') && <RejectedList result={result} />}

      {/* Reroute comparison */}
      {comparison && (
        <div className="space-y-1.5 rounded-lg border border-indigo-800/60 bg-indigo-950/30 p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">Comparison with previous route</div>
          {!comparison.previous_route_provided ? (
            <p className="text-slate-400">No previous route was supplied, so no comparison is available.</p>
          ) : (
            <>
              <div className="flex items-center gap-1.5">
                {comparison.previous_route_still_valid ? (
                  <><CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> <span className="text-emerald-300">Previous route is still valid under current constraints.</span></>
                ) : (
                  <><XCircle className="h-3.5 w-3.5 text-rose-400" /> <span className="text-rose-300">Previous route is no longer valid.</span></>
                )}
              </div>
              {comparison.reason && <p className="text-slate-300">{comparison.reason}</p>}
              {comparison.affected_zone_ids && comparison.affected_zone_ids.length > 0 && (
                <p className="text-slate-300">Affected zones: {comparison.affected_zone_ids.map(zoneName).join(', ')}</p>
              )}
              {typeof comparison.previous_distance_km === 'number' && (
                <p className="text-slate-400">
                  Previous route distance used for comparison: {fmtKm(comparison.previous_distance_km)}
                  <span className="text-slate-500"> (whole stored geometry of the previous candidate)</span>
                </p>
              )}
              {comparison.previous_route_violations && comparison.previous_route_violations.length > 0 && (
                <details className="text-slate-400">
                  <summary className="cursor-pointer text-[11px]">{comparison.previous_route_violations.length} violating segment(s)</summary>
                  <ul className="mt-1 space-y-0.5 text-[10px]">
                    {comparison.previous_route_violations.map((v, i) => (
                      <li key={i}>#{v.segment_index} {v.reason_code ?? ''} {v.zone_ids?.length ? `· ${v.zone_ids.map(zoneName).join(', ')}` : ''}</li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      )}

      {/* Candidate cards */}
      {result.candidates.length > 0 && (
        <ul className="space-y-2">
          {result.candidates.map((c, i) => (
            <CandidateCard
              key={c.id}
              c={c}
              color={candidateColor(i)}
              selected={c.id === selectedId}
              onSelect={() => onSelect(c.id)}
              deltaKm={c.distance_km - shortestKm}
              shortestKm={shortestKm}
              reroute={deltaFor(c.id)}
              engineReady={engineReady}
              onValidate={onValidate}
              zoneName={zoneName}
            />
          ))}
        </ul>
      )}

      {result.rejected.length > 0 && !(result.fewer_alternatives_reason || result.status === 'no_feasible_route') && (
        <Section title="Rejected alternatives" count={result.rejected.length}>
          <RejectedList result={result} bare />
        </Section>
      )}

      {result.snapping.length > 0 && (
        <Section title="Snapping" count={result.snapping.length} defaultOpen>
          <table className="w-full text-[10px]">
            <thead className="text-slate-500">
              <tr><th className="text-left font-normal">Point</th><th className="text-left font-normal">Input → snapped</th><th className="text-right font-normal">Moved</th></tr>
            </thead>
            <tbody className="text-slate-300">
              {result.snapping.map((s, i) => (
                <tr key={i} className="align-top">
                  <td className="py-0.5 pr-1 capitalize">{s.role}</td>
                  <td className="py-0.5">
                    <div>{fmtCoord(s.input)}</div>
                    <div className="text-slate-500">→ {fmtCoord(s.snapped)}{s.method ? ` (${s.method})` : ''}</div>
                  </td>
                  <td className={`py-0.5 text-right ${s.distance_km > 5 ? 'text-amber-300' : ''}`}>{s.distance_km.toFixed(2)} km</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {result.warnings.length > 0 && (
        <Section title="Warnings" count={result.warnings.length} defaultOpen>
          <ul className="list-disc space-y-1 pl-4 text-amber-200/90">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Section>
      )}

      <Section title="Constraints applied" count={applied.length}>
        {result.constraints ? (
          <div className="space-y-1 text-[11px] text-slate-300">
            {result.constraints.evaluated_at && <p className="text-slate-500">Evaluated at {new Date(result.constraints.evaluated_at).toLocaleString()}</p>}
            {applied.length === 0 && <p className="text-slate-500">No exclusion zones were in force for this request.</p>}
            {applied.map((z) => <p key={z.id}>• {z.name} <span className="text-slate-500">({z.kind}, buffer {z.buffer_km} km)</span></p>)}
            {ignored.map((z) => <p key={z.id} className="text-slate-500">◦ {z.name} — ignored: {z.ignored_reason}</p>)}
          </div>
        ) : (
          <p className="text-slate-500">No constraint summary returned.</p>
        )}
      </Section>

      {result.data_limitations.length > 0 && (
        <Section title="Data limitations" defaultOpen>
          <ul className="list-disc space-y-1 pl-4 text-[11px] text-slate-300">{result.data_limitations.map((d, i) => <li key={i}>{d}</li>)}</ul>
        </Section>
      )}

      <Section title="Versions & timings">
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px] text-slate-400">
          {JSON.stringify({ versions: result.versions, timings_ms: result.timings_ms }, null, 2)}
        </pre>
      </Section>
    </div>
  );
};

const RejectedList: React.FC<{ result: CandidateSetResponse; bare?: boolean }> = ({ result, bare }) => (
  <div className={bare ? '' : 'rounded-md border border-slate-800 bg-slate-950/60 p-2'}>
    {!bare && <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Rejected alternatives ({result.rejected.length})</div>}
    <ul className="space-y-1 text-[11px]">
      {result.rejected.map((r, i) => (
        <li key={i} className="text-slate-300">
          <span className="font-medium">{r.label ?? r.strategy ?? 'Candidate'}</span>
          {r.reason_code && <span className="ml-1 rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-400">{r.reason_code}</span>}
          {r.reason && <div className="text-slate-500">{r.reason}</div>}
        </li>
      ))}
    </ul>
  </div>
);

interface CardProps {
  c: Candidate;
  color: string;
  selected: boolean;
  onSelect: () => void;
  deltaKm: number;
  shortestKm: number;
  reroute?: { added_distance_km: number; added_distance_nm: number; expected_delay_hours?: number; delay_assumption?: string };
  engineReady: boolean;
  onValidate: (c: Candidate) => Promise<ValidationResponse>;
  zoneName: (id: string) => string;
}

const CandidateCard: React.FC<CardProps> = ({ c, color, selected, onSelect, deltaKm, shortestKm, reroute, engineReady, onValidate, zoneName }) => {
  const [showLegs, setShowLegs] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<ValidationResponse | null>(null);
  const [checkError, setCheckError] = useState<ApiError | null>(null);
  const v = c.validation;

  const recheck = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      setCheck(await onValidate(c));
    } catch (e) {
      setCheck(null);
      setCheckError(toApiError(e));
    } finally {
      setChecking(false);
    }
  };

  return (
    <li
      className={`cursor-pointer rounded-lg border p-3 transition-colors ${selected ? 'border-slate-400 bg-slate-800/80' : 'border-slate-800 bg-slate-950/60 hover:border-slate-600'}`}
      onClick={onSelect}
      style={{ borderLeft: `4px solid ${color}` }}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <span className="text-[10px] text-slate-500">#{c.rank}</span> {c.label}
          </div>
          <div className="text-[10px] text-slate-500">{c.method}</div>
        </div>
        <div className="text-right">
          <div className="font-semibold text-slate-100">{fmtKm(c.distance_km)}</div>
          <div className="text-[10px] text-slate-400">{fmtNm(c.distance_nm)}</div>
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
        <span className={deltaKm > 0.5 ? 'text-amber-300' : 'text-emerald-300'}>
          {deltaKm > 0.5 ? `${fmtSigned(deltaKm, 'km')} (${((deltaKm / shortestKm) * 100).toFixed(1)}%) vs shortest` : 'Shortest'}
        </span>
        <span className={`flex items-center gap-1 ${v.is_valid ? 'text-emerald-300' : 'text-rose-300'}`} title={v.validator_version ? `validator ${v.validator_version}` : undefined}>
          {v.is_valid ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
          {v.is_valid ? 'Validated' : 'Validation failed'}
          {v.checks && <span className="text-slate-500">({Object.entries(v.checks).map(([k, s]) => `${k}: ${String(s)}`).join(', ')})</span>}
        </span>
      </div>

      {reroute && (
        <div className="mt-1.5 rounded bg-indigo-950/40 px-2 py-1 text-[11px] text-indigo-200">
          {fmtSigned(reroute.added_distance_km, 'km')} ({fmtSigned(reroute.added_distance_nm, 'nm', 1)}) vs previous route
          {typeof reroute.expected_delay_hours === 'number' && <> · delay {fmtSigned(reroute.expected_delay_hours, 'h', 2)}</>}
          {reroute.delay_assumption && <div className="text-[10px] text-indigo-300/70">{reroute.delay_assumption}</div>}
        </div>
      )}

      <div className="mt-2 flex flex-wrap gap-1">
        {c.traversed_passages.length === 0 ? (
          <span className="text-[10px] text-slate-500">No registered chokepoint passage</span>
        ) : (
          c.traversed_passages.map((p) => (
            <span key={p.id} className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">{p.name}</span>
          ))
        )}
      </div>

      {selected && (
        <div className="mt-2 space-y-2" onClick={(e) => e.stopPropagation()}>
          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
            {c.explanation.map((l, i) => <li key={i}>{l}</li>)}
          </ul>
          {c.warnings.length > 0 && (
            <ul className="space-y-0.5 text-[11px] text-amber-200">
              {c.warnings.map((w, i) => <li key={i} className="flex gap-1"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{w}</li>)}
            </ul>
          )}

          <button type="button" onClick={() => setShowLegs(!showLegs)} className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200">
            {showLegs ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} Legs ({c.legs.length})
          </button>
          {showLegs && (
            <table className="w-full text-[10px] text-slate-300">
              <thead className="text-slate-500"><tr><th className="text-left font-normal">Leg</th><th className="text-left font-normal">From → to</th><th className="text-right font-normal">Distance</th><th className="text-right font-normal">Geometry</th></tr></thead>
              <tbody>
                {c.legs.map((l) => (
                  <tr key={l.leg} className="align-top">
                    <td>{l.leg}</td>
                    <td>{fmtCoord(l.from)}<br /><span className="text-slate-500">→ {fmtCoord(l.to)}</span></td>
                    <td className="text-right">{fmtKm(l.distance_km)}</td>
                    <td className={`text-right ${l.geometry_source === 'coarse_fallback' ? 'text-amber-300' : ''}`}>{l.geometry_source} · {l.points} pts</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div className="space-y-1.5 border-t border-slate-700/60 pt-2">
            <button
              type="button"
              onClick={recheck}
              disabled={!engineReady || checking}
              className="flex items-center gap-1.5 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              title="POST /api/v1/routes/validate with this geometry and the currently saved zones"
            >
              {checking ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
              Re-check against current zones
            </button>
            <ErrorAlert error={checkError} compact onDismiss={() => setCheckError(null)} />
            {check && (
              <div className={`rounded p-2 text-[11px] ${check.is_valid ? 'bg-emerald-950/40 text-emerald-200' : 'bg-rose-950/40 text-rose-200'}`}>
                {check.is_valid ? 'Still valid' : `Invalid — ${check.invalid_segments.length} segment issue(s)`} · {check.segment_count} segments · {fmtKm(check.total_distance_km)}
                {!check.is_valid && (
                  <ul className="mt-1 space-y-0.5 text-[10px]">
                    {check.invalid_segments.slice(0, 8).map((s, i) => (
                      <li key={i}>#{s.segment_index} {s.reason_code}{s.zone_ids?.length ? ` · ${s.zone_ids.map(zoneName).join(', ')}` : ''}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </li>
  );
};
