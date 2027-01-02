import type { ReactNode } from 'react';
import { Ban, CheckCircle2 } from 'lucide-react';
import type { Plan, PlanCandidate } from '../api/types';
import { missingReason } from '../lib/classify';
import { duration, metres, nm, num, percent, tonnes, usd, utc, utcDate, visibility, windKn, withRange } from '../lib/format';
import { FUEL_METHOD } from '../lib/labels';
import { Notice, RiskBadge, Section, SecurityBadge } from '../ui/kit';

const List = ({ title, items }: { title: string; items: string[] }) =>
  items.length ? (
    <div><h3 className="font-medium text-muted">{title}</h3><ul className="mt-1 list-disc space-y-1 pl-5 marker:text-faint">{items.map((t) => <li key={t}>{t}</li>)}</ul></div>
  ) : null;

const CONFIDENCE = { LOW: 'Low confidence', MEDIUM: 'Medium confidence', HIGH: 'High confidence' };

/** What is recommended, why, what it costs, and how sure the system is. */
export function Recommendation({ plan, action }: { plan: Plan; action?: ReactNode }) {
  const r = plan.recommendation;
  const c = plan.candidates.find((x) => x.id === r.candidateId);
  const level = { LOW: 1, MEDIUM: 2, HIGH: 3 }[r.confidence];
  return (
    <Section
      title={c ? 'Recommended route' : 'No route recommended'}
      aside={(
        <span className="inline-flex items-center gap-2 text-muted">
          <span className="flex items-end gap-0.5" aria-hidden="true">{[1, 2, 3].map((i) => <span key={i} className={`w-1 rounded-sm ${i <= level ? 'bg-accent' : 'bg-line'}`} style={{ height: 4 + i * 3 }} />)}</span>
          {CONFIDENCE[r.confidence]}
        </span>
      )}
    >
      <div className="space-y-4">
        <div>
          {c && <p className="mb-1 font-semibold text-accent">{c.label}</p>}
          <p className="text-lg font-semibold leading-snug">{r.headline}</p>
        </div>
        {c && (
          <dl className="tabular grid grid-cols-2 gap-x-4 gap-y-2 border-y border-line py-3">
            <div><dt className="text-muted">Arrival</dt><dd>{utc(c.eta)}</dd></div>
            <div><dt className="text-muted">Distance</dt><dd>{nm(c.distanceNm)}</dd></div>
            <div><dt className="text-muted">Fuel</dt><dd>{withRange(c.fuel?.valueT, c.fuel?.lowT, c.fuel?.highT, 0, 't')}</dd></div>
            <div><dt className="text-muted">Risk</dt><dd><RiskBadge score={c.risk?.score} classification={c.risk?.classification} /></dd></div>
          </dl>
        )}
        <List title={c ? 'Reasons' : 'Why'} items={r.reasons} />
        <List title="Trade-offs" items={r.tradeoffs} />
        <List title="Cautions" items={r.cautions} />
        {action}
        <p className="text-[0.8125rem] text-muted">Decision support only, not for navigation. The master decides the route.</p>
      </div>
    </Section>
  );
}

/** Missing inputs, warnings and the synthetic-model notice. Shown above the results so nobody reads past them. */
export function PlanNotices({ plan }: { plan: Plan }) {
  const synthetic = [plan.models?.risk, plan.models?.fuel].filter((m) => m?.trainingData === 'SYNTHETIC');
  const down = plan.sources.filter((s) => s.status === 'UNAVAILABLE');
  return (
    <div className="space-y-2.5">
      {(plan.degraded || plan.warnings.length > 0) && (
        <Notice tone="warn">
          {plan.degraded && <p className="font-semibold">This plan was made with missing inputs</p>}
          {down.map((s) => <p key={s.kind}>{s.provider}: {s.note ?? 'did not answer'}</p>)}
          {plan.warnings.map((w) => <p key={w}>{w}</p>)}
        </Notice>
      )}
      {synthetic.length > 0 && (
        <Notice tone="warn">
          <p><strong className="font-semibold">Risk and fuel figures come from models trained on synthetic data.</strong> They are not validated against real voyages.</p>
          {[...new Set(synthetic.map((m) => m!.notice).filter(Boolean))].map((n) => <p key={n} className="text-muted">{n}</p>)}
        </Notice>
      )}
    </div>
  );
}

function Delta({ value, base, text }: { value: number | null | undefined; base: number | null | undefined; text: (v: number) => string }) {
  if (typeof value !== 'number' || typeof base !== 'number') return null;
  const d = value - base;
  if (Math.round(d) === 0) return null;
  return <span className="block text-[0.8125rem] text-muted">{d > 0 ? '+' : '−'}{text(Math.abs(d))}</span>;
}

const Missing = ({ why }: { why: string }) => <span className="text-muted">Not available<span className="block text-[0.8125rem]">{why}</span></span>;

/** Candidates side by side: one column each, one row per measure. */
export function CandidateTable({ plan, focusId, selectedId, onFocus }: { plan: Plan; focusId: string; selectedId: string | null; onFocus: (id: string) => void }) {
  const ref = plan.candidates.find((c) => c.recommended) ?? plan.candidates[0];
  const isRef = (c: PlanCandidate) => c.id === ref?.id;
  const weather = (v: number | null | undefined, show: (v: number) => ReactNode) =>
    (typeof v === 'number' ? show(v) : <Missing why={missingReason(plan, 'weather')} />);
  const rows: { label: string; cell: (c: PlanCandidate) => ReactNode }[] = [
    {
      label: 'Limits',
      cell: (c) => (c.feasible
        ? <span className="inline-flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-ok" aria-hidden="true" />Within limits</span>
        : <span className="text-danger"><Ban className="mr-1.5 inline h-4 w-4" aria-hidden="true" />Not feasible{c.violations.map((v) => <span key={v} className="block text-[0.8125rem]">{v}</span>)}</span>),
    },
    { label: 'Score of 100', cell: (c) => <strong className="font-semibold">{num(c.score?.total)}</strong> },
    { label: 'Distance', cell: (c) => <>{nm(c.distanceNm)}{!isRef(c) && <Delta value={c.distanceNm} base={ref?.distanceNm} text={nm} />}</> },
    { label: 'Duration', cell: (c) => <>{duration(c.durationHours)}{!isRef(c) && <Delta value={c.durationHours} base={ref?.durationHours} text={duration} />}</> },
    { label: 'Arrival', cell: (c) => utc(c.eta) },
    {
      label: 'Fuel (range)',
      cell: (c) => (c.fuel
        ? <>{withRange(c.fuel.valueT, c.fuel.lowT, c.fuel.highT, 0, 't')}{!isRef(c) && <Delta value={c.fuel.valueT} base={ref?.fuel?.valueT} text={tonnes} />}{FUEL_METHOD[c.fuel.method] && <span className="block text-[0.8125rem] text-warn">{FUEL_METHOD[c.fuel.method]}</span>}</>
        : <Missing why={missingReason(plan, 'fuel')} />),
    },
    { label: 'CO₂', cell: (c) => tonnes(c.fuel?.co2T) },
    {
      label: 'Cost',
      cell: (c) => {
        if (!c.cost || (c.cost.totalUsd === null && c.cost.fuelUsd === null && c.cost.operatingUsd === null)) return <Missing why={missingReason(plan, 'cost', c)} />;
        return <>{usd(c.cost.totalUsd)}{!isRef(c) && <Delta value={c.cost.totalUsd} base={ref?.cost?.totalUsd} text={usd} />}<span className="block text-[0.8125rem] text-muted">Fuel {usd(c.cost.fuelUsd).toLowerCase()}, operating {usd(c.cost.operatingUsd).toLowerCase()}</span></>;
      },
    },
    { label: 'Risk (range)', cell: (c) => (c.risk ? <RiskBadge {...c.risk} /> : <Missing why={missingReason(plan, 'risk')} />) },
    { label: 'Highest waves', cell: (c) => weather(c.weather?.maxWaveHeightM, metres) },
    { label: 'Strongest wind', cell: (c) => weather(c.weather?.maxWindSpeedMs, (v) => <>{windKn(v)}{typeof c.weather?.maxGustMs === 'number' && <span className="text-muted">, gusts {windKn(c.weather.maxGustMs)}</span>}</>) },
    { label: 'Lowest visibility', cell: (c) => visibility(c.weather?.minVisibilityM) },
    { label: 'Forecast coverage', cell: (c) => percent(c.weather?.coverage) },
    { label: 'Wave forecast coverage', cell: (c) => percent(c.weather?.waveCoverage) },
    {
      label: 'Security',
      cell: (c) => <><SecurityBadge level={c.security?.maxLevel} />{c.security?.areas.map((a) => <span key={a.id} className="block text-[0.8125rem] text-muted">{a.name}, level {a.level}{a.distanceNm !== null && `, ${nm(a.distanceNm)}`}</span>)}</>,
    },
    { label: 'Passages', cell: (c) => (c.passages.length ? c.passages.map((p) => p.name).join(', ') : 'None') },
  ];
  return (
    <div className="scrollbar-thin relative overflow-x-auto rounded-lg border border-line bg-panel" tabIndex={0} role="region" aria-label="Route comparison, scrolls sideways">
      <table className="ops-table">
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 z-10 min-w-28 bg-panel sm:min-w-40"><span className="sr-only">Measure</span></th>
            {plan.candidates.map((c) => (
              <th key={c.id} scope="col" className={`min-w-44 ${c.id === focusId ? 'bg-raised' : ''}`}>
                <button type="button" aria-pressed={c.id === focusId} onClick={() => onFocus(c.id)} className="block w-full text-left">
                  <span className="block text-sm font-semibold text-ink">{c.label}</span>
                  <span className="block text-accent">{[c.recommended && 'Recommended', c.id === selectedId && 'Selected', c.id === focusId ? 'On map' : 'Show on map'].filter(Boolean).join(' · ')}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row" className="sticky left-0 z-10 bg-panel">{r.label}</th>
              {plan.candidates.map((c) => <td key={c.id} className={c.id === focusId ? 'bg-raised' : ''}>{r.cell(c)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Explanation and warnings of one candidate. */
export function CandidateNotes({ candidate }: { candidate: PlanCandidate }) {
  if (!candidate.explanation.length && !candidate.warnings.length) return null;
  return <div className="space-y-3"><List title={`About ${candidate.label}`} items={candidate.explanation} /><List title="Warnings" items={candidate.warnings} /></div>;
}

export function ModelNotes({ plan }: { plan: Plan }) {
  const models = [['Risk', plan.models?.risk], ['Fuel', plan.models?.fuel]] as const;
  return (
    <div className="space-y-3">
      {plan.models ? models.map(([kind, m]) => m && (
        <p key={kind}>
          <span className="font-medium">{kind} model</span> <span className="text-muted">{m.name} {m.version}, {m.trainingData === 'SYNTHETIC' ? 'trained on synthetic data' : 'trained on observed voyages'}{m.trainedAt && `, ${utcDate(m.trainedAt)}`}, {m.validated ? 'validated' : 'not validated'}</span>
        </p>
      )) : <p className="text-muted">No prediction model was used for this plan.</p>}
      <List title="Limitations" items={plan.limitations} />
    </div>
  );
}
