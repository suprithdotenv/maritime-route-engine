import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Loader2, Navigation, ShieldCheck, XCircle } from 'lucide-react';
import type { Candidate, CandidateEvaluation, CandidateSetResponse, Estimate, RerouteCandidateDelta, ValidationResponse } from '../../../types';
import { type ApiError, toApiError } from '../../../services/api';
import { ErrorAlert } from '../../common/ErrorAlert';
import { fmtKm, fmtSigned } from '../../../lib/format';
import { fmtCoord } from '../../../lib/geo';

interface Props {
  c: Candidate;
  result: CandidateSetResponse;
  selected: boolean;
  onSelect: () => void;
  shortestKm: number;
  evaluation?: CandidateEvaluation;
  departureIso?: string;
  rerouteDelta?: RerouteCandidateDelta;
  onStart: () => void;
  onValidate: (c: Candidate) => Promise<ValidationResponse>;
  engineReady: boolean;
  zoneName: (id: string) => string;
  children?: React.ReactNode; // extra selected-route sections (reroute)
}

const fmtDuration = (h: number) => {
  const d = Math.floor(h / 24);
  const hh = Math.round(h - d * 24);
  return d > 0 ? `${d} d ${hh} h` : `${hh} h`;
};

const est = (e: Estimate, unit = e.units) =>
  e.abstained || e.value === null ? null : `${e.value.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit}`;

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="space-y-1.5">
    <div className="text-[11px] font-medium uppercase tracking-wide text-muted">{title}</div>
    {children}
  </div>
);

/** Google-directions-style route card with expandable details. */
export const RouteCard: React.FC<Props> = (p) => {
  const { c, selected } = p;
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<ValidationResponse | null>(null);
  const [checkErr, setCheckErr] = useState<ApiError | null>(null);
  const delta = c.distance_km - p.shortestKm;
  const pct = p.shortestKm > 0 ? (delta / p.shortestKm) * 100 : 0;
  const v = c.validation;
  const ev = p.evaluation;
  const etaDate = ev && !ev.eta.abstained && ev.eta.value !== null && p.departureIso ? new Date(new Date(p.departureIso).getTime() + ev.eta.value * 3600e3) : null;

  return (
    <li className={`border-b border-line transition-colors ${selected ? 'bg-accent/[0.05]' : 'hover:bg-white/[0.03]'}`}>
      <div className="flex cursor-pointer gap-3 px-4 py-3" onClick={p.onSelect} role="button" tabIndex={0} aria-pressed={selected} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.onSelect(); } }}>
        <div className={`mt-1 w-1 shrink-0 self-stretch rounded-full ${selected ? 'bg-accent' : 'bg-transparent'}`} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <div className="min-w-0">
              <div className={`truncate text-[15px] ${selected ? 'font-medium text-ink' : 'text-ink'}`}>{c.label}</div>
              <div className="text-xs text-muted">via {c.traversed_passages.length ? c.traversed_passages.map((x) => x.name.split(' & ')[0]).join(', ') : 'open ocean'}</div>
            </div>
            <div className="shrink-0 text-right">
              <div className={`text-[17px] ${delta < 0.5 ? 'text-ok' : 'text-ink'} ${selected ? 'font-medium' : ''}`}>{c.distance_nm.toLocaleString(undefined, { maximumFractionDigits: 0 })} nm</div>
              <div className="text-xs text-muted">{fmtKm(c.distance_km)}</div>
            </div>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className={delta < 0.5 ? 'text-ok' : 'text-warn'} title="Ranking is by distance; at constant speed the shortest route is also the fastest.">
              {delta < 0.5 ? 'Shortest (fastest at constant speed)' : `+${pct.toFixed(1)}% vs fastest (${fmtSigned(delta, 'km')})`}
            </span>
            <span className={`flex items-center gap-1 ${v.is_valid ? 'text-ok' : 'text-danger'}`}>
              {v.is_valid ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
              {v.is_valid ? 'Validated' : 'Validation failed'}
            </span>
            {c.warnings.length > 0 && <span className="flex items-center gap-1 text-warn"><AlertTriangle className="h-3.5 w-3.5" /> {c.warnings.length} warning(s)</span>}
          </div>

          {ev && (
            <div className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-ink">
              {etaDate ? <span>ETA <strong className="font-medium">{etaDate.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</strong></span> : <span className="text-muted">ETA: {ev.eta.reason || 'not estimated'}</span>}
              {!ev.duration.abstained && ev.duration.value !== null && <span>{fmtDuration(ev.duration.value)} at sea</span>}
              <span>{est(ev.fuel) ? `Fuel ${est(ev.fuel)}` : <span className="text-muted">Fuel: not estimated</span>}</span>
              <span>{est(ev.co2) ? `CO₂ ${est(ev.co2)}` : <span className="text-muted">CO₂: not estimated</span>}</span>
            </div>
          )}

          {p.rerouteDelta && (
            <div className="mt-1.5 rounded bg-accent/15 px-2 py-1 text-xs text-accent">
              {fmtSigned(p.rerouteDelta.added_distance_nm, 'nm', 1)} vs remaining previous route
              {typeof p.rerouteDelta.expected_delay_hours === 'number' && <> · {fmtSigned(p.rerouteDelta.expected_delay_hours, 'h', 1)} delay</>}
              {p.rerouteDelta.delay_assumption && <div className="text-[11px] opacity-80">{p.rerouteDelta.delay_assumption}</div>}
            </div>
          )}

          <div className="mt-2 flex flex-wrap gap-1">
            {c.traversed_passages.map((x) => (
              <span key={x.id} className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink">{x.name}</span>
            ))}
          </div>

          {selected && (
            <div className="mt-3 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
              <button type="button" onClick={p.onStart} className="flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-abyss hover:bg-accent-strong" title="Play back this route at a chosen speed (simulation, not live tracking)">
                <Navigation className="h-4 w-4" /> Simulate voyage
              </button>
              <button type="button" onClick={() => setOpen(!open)} className="flex h-9 items-center gap-1 rounded-lg border border-line px-3.5 text-sm font-medium text-ink hover:bg-white/[0.06]">
                Details {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
            </div>
          )}
        </div>
      </div>

      {selected && open && (
        <div className="space-y-4 border-t border-line bg-white/[0.03] px-5 py-4 text-xs text-ink">
          <Section title="Why this route">
            <ul className="list-disc space-y-1 pl-4">{c.explanation.map((l, i) => <li key={i}>{l}</li>)}</ul>
          </Section>
          {c.warnings.length > 0 && (
            <Section title="Warnings">
              <ul className="space-y-1 text-warn">{c.warnings.map((w, i) => <li key={i} className="flex gap-1"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</li>)}</ul>
            </Section>
          )}
          <Section title={`Legs (${c.legs.length})`}>
            <ol className="space-y-1">
              {c.legs.map((l) => (
                <li key={l.leg} className="flex justify-between gap-2">
                  <span>Leg {l.leg}: {fmtCoord(l.from)} → {fmtCoord(l.to)}</span>
                  <span className={`shrink-0 ${l.geometry_source === 'coarse_fallback' ? 'text-warn' : 'text-muted'}`}>{fmtKm(l.distance_km)} · {l.geometry_source}</span>
                </li>
              ))}
            </ol>
          </Section>
          <Section title="Validation">
            <p className="text-muted">{v.is_valid ? 'Passed' : 'Failed'} segment-level validation{v.checks ? ` (${Object.entries(v.checks).map(([k, s]) => `${k}: ${String(s)}`).join(', ')})` : ''}{v.validator_version ? ` · ${v.validator_version}` : ''}.</p>
            <button type="button" disabled={!p.engineReady || checking}
              onClick={async () => { setChecking(true); setCheckErr(null); try { setCheck(await p.onValidate(c)); } catch (e) { setCheck(null); setCheckErr(toApiError(e)); } finally { setChecking(false); } }}
              className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-panel px-3 text-xs font-medium text-accent hover:bg-white/[0.06] disabled:opacity-40">
              {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Re-check against current zones
            </button>
            <ErrorAlert error={checkErr} compact />
            {check && (
              <p className={check.is_valid ? 'text-ok' : 'text-danger'}>
                {check.is_valid ? 'Still valid under the zones in force now.' : `Invalid now: ${check.invalid_segments.length} segment issue(s)`}
                {!check.is_valid && check.invalid_segments.slice(0, 5).map((s, i) => <span key={i} className="block text-[11px]">#{s.segment_index} {s.reason_code}{s.zone_ids?.length ? ` · ${s.zone_ids.map(p.zoneName).join(', ')}` : ''}</span>)}
              </p>
            )}
          </Section>
          {p.result.snapping.length > 0 && (
            <Section title="Snapping to navigable water">
              {p.result.snapping.map((s, i) => (
                <div key={i} className="flex justify-between gap-2">
                  <span className="capitalize">{s.role}</span>
                  <span className={`text-right ${s.distance_km > 5 ? 'text-warn' : 'text-muted'}`}>{fmtCoord(s.input)} → {fmtCoord(s.snapped)} · {s.distance_km.toFixed(2)} km</span>
                </div>
              ))}
            </Section>
          )}
          {ev && (
            <Section title="Estimate assumptions">
              <ul className="list-disc space-y-0.5 pl-4 text-muted">
                {[...new Set([...ev.eta.assumptions, ...ev.fuel.assumptions, ...ev.co2.assumptions])].map((a, i) => <li key={i}>{a}</li>)}
                {ev.fuel.abstained && ev.fuel.reason && <li>Fuel/CO₂: {ev.fuel.reason}</li>}
              </ul>
            </Section>
          )}
          {p.children}
          {p.result.data_limitations.length > 0 && (
            <Section title="Data limitations">
              <ul className="list-disc space-y-1 pl-4 text-muted">{p.result.data_limitations.map((d, i) => <li key={i}>{d}</li>)}</ul>
            </Section>
          )}
        </div>
      )}
    </li>
  );
};
