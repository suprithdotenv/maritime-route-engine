import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { type ApiError, toApiError } from '../../services/api';
import { getPlan, getSecurityAreas, rescore } from '../api/platform';
import type { Plan, PlanCandidate, Priorities, Voyage } from '../api/types';
import { ProfileChart, SegmentTable } from '../charts/ProfileChart';
import { ScoreChart } from '../charts/ScoreChart';
import { METRICS, NO_DATA, missingReason, type MetricId } from '../lib/classify';
import { bearing, currentKn, metres, nm, num, tonnes, utc, visibility, windKn } from '../lib/format';
import { clearPlanRun, startPlan, usePlanRun } from '../lib/planRuns';
import { continuousSegments, distances } from '../lib/route';
import { useLoad } from '../lib/useLoad';
import { MetricLegend } from '../map/MetricLegend';
import type { MapPoint } from '../map/OpsMap';
import { DataStatusBadge, Empty, ErrorNote, Loading, Notice, RiskBadge, Section, SourceList } from '../ui/kit';
import { PriorityFields } from '../ui/PriorityFields';
import { CandidateNotes, CandidateTable, ModelNotes, PlanNotices, Recommendation } from './PlanReport';
import { SelectDialog } from './SelectDialog';

const OpsMap = lazy(() => import('../map/OpsMap'));
const METRIC_IDS: MetricId[] = ['risk', 'wave', 'wind', 'security'];

const endpoints = (v: Voyage): MapPoint[] => [
  { key: 'o', ...v.origin, className: 'viq-marker viq-marker-origin', text: 'A', title: `Origin: ${v.origin.name}` },
  { key: 'd', ...v.destination, className: 'viq-marker viq-marker-dest', text: 'B', title: `Destination: ${v.destination.name}` },
];

function Running({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.round((now - startedAt) / 1000));
  return (
    <div className="flex gap-3 rounded-lg border border-line bg-deep p-3">
      <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-accent" aria-hidden="true" />
      <div>
        <p role="status" className="font-semibold">Calculating routes, weather, risk and fuel</p>
        <p className="tabular text-muted">{s < 120 ? 'This can take up to two minutes.' : 'This is taking longer than usual.'} {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')} elapsed. You can open other pages meanwhile.</p>
      </div>
    </div>
  );
}

/** Conditions in one segment, in step with the chart and the map. */
function SegmentReadout({ candidate, index, chosen }: { candidate: PlanCandidate; index: number; chosen: boolean }) {
  const s = candidate.segments[index];
  const cum = useMemo(() => distances(candidate.segments), [candidate]);
  if (!s) return null;
  const c = s.conditions;
  const from = (d: number | null | undefined) => (typeof d === 'number' ? `, from ${bearing(d)}` : '');
  const factors = [...(s.riskFactors ?? [])].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, 3);
  const cells: [string, React.ReactNode][] = [
    ['Risk', <RiskBadge key="r" score={s.riskScore} classification={s.riskClassification} />],
    ['Waves', `${metres(c?.waveHeightM)}${from(c?.waveDirectionDeg)}`],
    ['Wind', `${windKn(c?.windSpeedMs)}${from(c?.windDirectionDeg)}`],
    ['Gusts', windKn(c?.windGustMs)],
    ['Current', `${currentKn(c?.currentSpeedMs)}${typeof c?.currentDirectionDeg === 'number' ? `, towards ${bearing(c.currentDirectionDeg)}` : ''}`],
    ['Visibility', visibility(c?.visibilityM)],
    ['Security', METRICS.security.text(s)],
    ['Fuel', num(s.fuelT, 1, 't')],
  ];
  return (
    <div className="mb-4">
      <div className="flex flex-wrap items-center gap-x-3">
        <p className="tabular font-semibold">{chosen || s.riskScore === null ? `Segment ${index + 1}` : `Highest risk: segment ${index + 1}`} of {candidate.segments.length}</p>
        <p className="tabular text-muted">{num(cum[index])}–{nm(cum[index + 1])} · {utc(s.eta)}</p>
        {c && <DataStatusBadge status={c.status} />}
      </div>
      <dl className="tabular mt-2 grid grid-cols-2 gap-x-5 gap-y-1.5 sm:grid-cols-4">
        {cells.map(([k, v]) => <div key={k}><dt className="text-[0.8125rem] text-muted">{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {factors.length > 0 && <p className="tabular mt-2 text-muted">Main risk factors: {factors.map((f) => `${f.label} (${f.contribution < 0 ? '−' : '+'}${num(Math.abs(f.contribution), 1)})`).join(', ')}</p>}
    </div>
  );
}

function PlanResult({ voyage, plan, onPlan, onChanged }: { voyage: Voyage; plan: Plan; onPlan: (p: Plan) => void; onChanged: () => void }) {
  const selectedId = voyage.selection?.planId === plan.id ? voyage.selection.candidateId : null;
  const [focusId, setFocusId] = useState(selectedId ?? plan.recommendation.candidateId ?? plan.candidates[0]?.id ?? '');
  const focus = plan.candidates.find((c) => c.id === focusId) ?? plan.candidates[0];
  const [metric, setMetric] = useState<MetricId>('risk');
  const [hover, setHover] = useState<number | null>(null);
  const [showAreas, setShowAreas] = useState(true);
  const [choosing, setChoosing] = useState(false);
  const [priorities, setPriorities] = useState<Priorities>(plan.priorities);
  const [ranking, setRanking] = useState(false);
  const [rankError, setRankError] = useState<ApiError | null>(null);
  const areas = useLoad((s) => getSecurityAreas(s), 'areas');

  const worst = useMemo(() => {
    let best = 0;
    focus?.segments.forEach((s, i) => { if ((s.riskScore ?? -1) > (focus.segments[best].riskScore ?? -1)) best = i; });
    return best;
  }, [focus]);
  const lineCoords = useMemo(() => (focus ? continuousSegments(focus.segments, focus.coordinates[0]?.[0]) : []), [focus]);
  const points = useMemo(() => endpoints(voyage), [voyage]);
  const lines = useMemo(() => plan.candidates.filter((c) => c.id !== focus?.id).map((c) => ({
    id: c.id, label: c.recommended ? `${c.label} (recommended)` : c.label, coordinates: c.coordinates, strong: c.recommended, dashed: !c.feasible,
  })), [plan, focus]);

  if (!focus) return <><PlanNotices plan={plan} /><Recommendation plan={plan} /></>;
  const active = Math.min(hover ?? worst, Math.max(0, focus.segments.length - 1));
  const at = lineCoords[active];
  const cursor = at ? at[Math.floor(at.length / 2)] : null;
  const canSelect = voyage.status === 'PLANNED' || voyage.status === 'ROUTE_SELECTED';
  const isRecommended = focus.id === plan.recommendation.candidateId;

  const rerank = async () => {
    setRanking(true);
    setRankError(null);
    try {
      onPlan(await rescore(voyage.id, priorities));
    } catch (e) {
      setRankError(toApiError(e));
    } finally {
      setRanking(false);
    }
  };
  const changeFocus = (id: string) => { setFocusId(id); setHover(null); };

  const action = (
    <div className="space-y-2">
      {canSelect && (focus.id === selectedId ? <p className="font-medium text-ok">{focus.label} is selected for this voyage.</p> : (
        <button type="button" className={`ops-btn w-full ${isRecommended ? 'ops-btn-primary' : ''}`} onClick={() => setChoosing(true)}>{focus.feasible ? 'Select' : 'Override and select'} {focus.label}</button>
      ))}
      {canSelect && !focus.feasible && <p className="text-danger">{focus.label} breaks a hard limit: {focus.violations.join('; ') || 'no detail given'}. Choosing it needs a reason.</p>}
      {canSelect && !isRecommended && plan.recommendation.candidateId && (
        <button type="button" className="ops-link" onClick={() => changeFocus(plan.recommendation.candidateId!)}>Go back to the recommended route</button>
      )}
    </div>
  );

  return (
    <div className="space-y-8">
      <PlanNotices plan={plan} />
      <div className="grid gap-x-8 gap-y-8 xl:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="min-w-0">
          <div className="relative h-[min(56vh,520px)] min-h-72 overflow-hidden rounded-t-lg border border-line bg-deep">
            <Suspense fallback={<div className="flex h-full items-center justify-center text-muted">Loading the map…</div>}>
              <OpsMap
                label={`Map of ${plan.candidates.length} candidate routes`} embedded lines={lines} focus={focus} metric={metric} cursor={cursor} points={points}
                areas={showAreas ? areas.data?.items : undefined} onLine={changeFocus} onSegment={setHover} fitKey={plan.id}
              />
            </Suspense>
          </div>
          <div className="space-y-2.5 rounded-b-lg border border-t-0 border-line bg-panel p-3">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <legend className="sr-only">Colour the route by</legend>
                <span className="text-muted" aria-hidden="true">Colour by</span>
                <span className="flex rounded-lg border border-[#4A6C88] p-0.5">
                  {METRIC_IDS.map((m) => (
                    <label key={m} className={`cursor-pointer rounded-md px-3 py-1 has-focus-visible:outline-2 has-focus-visible:outline-accent ${m === metric ? 'bg-accent-strong font-medium text-white' : 'text-muted hover:text-ink'}`}>
                      <input type="radio" name="metric" className="sr-only" checked={m === metric} onChange={() => setMetric(m)} />{METRICS[m].label}
                    </label>
                  ))}
                </span>
              </fieldset>
              <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4" checked={showAreas} onChange={(e) => setShowAreas(e.target.checked)} />Security areas</label>
              {areas.error && <span className="text-danger">Areas could not be loaded.</span>}
            </div>
            <MetricLegend metric={metric} hasMissing={focus.segments.some((s) => METRICS[metric].bin(s) === NO_DATA)} />
            {showAreas && !!areas.data?.items.length && <p className="text-[0.8125rem] text-muted">Dashed outlines are security areas in the colours of the security scale{areas.data.items.some((a) => a.approximate) && '; boundaries are approximate'}. Point at one for its level and source.</p>}
          </div>
          <Section title={`Conditions along ${focus.label}`} className="mt-7">
            <SegmentReadout candidate={focus} index={active} chosen={hover !== null} />
            <ProfileChart candidate={focus} active={active} onActive={setHover} missing={{ risk: missingReason(plan, 'risk'), weather: missingReason(plan, 'weather') }} />
            <SegmentTable candidate={focus} />
          </Section>
        </div>
        <div className="order-first space-y-8 xl:order-none">
          <Recommendation plan={plan} action={action} />
          <div className="hidden xl:block"><CandidateNotes candidate={focus} /></div>
        </div>
      </div>

      <Section title="Compare routes" aside={<span className="text-muted">Differences are against {plan.recommendation.candidateId ? 'the recommended route' : 'the first route'}</span>}>
        <CandidateTable plan={plan} focusId={focus.id} selectedId={selectedId} onFocus={changeFocus} />
      </Section>
      <div className="xl:hidden"><CandidateNotes candidate={focus} /></div>

      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Section title="Score breakdown"><ScoreChart plan={plan} focus={focus} /></Section>
        {canSelect && (
          <Section title="Change priorities">
            <p className="mb-3 text-muted">Ranks the same routes again from the stored predictions. Routes, weather and risk stay as they are.</p>
            <PriorityFields value={priorities} onChange={setPriorities} disabled={ranking} />
            {rankError && <div className="mt-3"><ErrorNote error={rankError} /></div>}
            <button type="button" className="ops-btn mt-4 w-full" disabled={ranking || Object.values(priorities).every((v) => v === 0)} onClick={() => void rerank()}>{ranking ? 'Ranking…' : 'Rank again'}</button>
          </Section>
        )}
      </div>

      <div className="grid gap-x-10 gap-y-8 border-t border-line pt-7 lg:grid-cols-2">
        <Section title="Data sources"><SourceList sources={plan.sources} /></Section>
        <Section title="Models and limitations"><ModelNotes plan={plan} /></Section>
      </div>
      {choosing && <SelectDialog plan={plan} candidate={focus} onClose={() => setChoosing(false)} onDone={() => { setChoosing(false); onChanged(); }} />}
    </div>
  );
}

/** Plan tab: run the calculation, then study, rank and choose. */
export function PlanView({ voyage, reload }: { voyage: Voyage; reload: () => Promise<void> }) {
  const run = usePlanRun(voyage.id);
  const [local, setLocal] = useState<Plan | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const selectedPlanId = voyage.selection?.planId;
  // A route was chosen from an earlier plan: that plan is what the voyage runs on, so it is shown first.
  const wantOld = !showLatest && !local && !!selectedPlanId && selectedPlanId !== voyage.latestPlan?.id;
  const old = useLoad(async (s) => (wantOld ? getPlan(voyage.id, selectedPlanId, s) : null), wantOld ? selectedPlanId : '-');

  useEffect(() => {
    if (!run?.plan) return;
    setLocal(run.plan);
    clearPlanRun(voyage.id);
    void reload();
  }, [run, voyage.id, reload]);

  const plan = local ?? (wantOld ? old.data : voyage.latestPlan);
  const running = !!run && !run.error && !run.plan;
  const canPlan = ['DRAFT', 'PLANNED', 'ROUTE_SELECTED'].includes(voyage.status);
  const interrupted = run?.error && (run.error.code === 'TIMEOUT' || run.error.code === 'NETWORK_ERROR' || run.error.status === 504);
  const planAgain = () => { setShowLatest(true); startPlan(voyage.id); };

  return (
    <div className="space-y-5">
      {running && <Running startedAt={run.startedAt} />}
      {run?.error && (
        <ErrorNote title={run.error.code === 'NO_FEASIBLE_ROUTE' ? 'No feasible route' : 'The plan could not be calculated'} error={run.error} onRetry={planAgain}>
          {interrupted && <p className="text-muted">The calculation may still finish on the server. <button type="button" className="ops-link" onClick={() => { clearPlanRun(voyage.id); void reload(); }}>Check for a finished plan</button></p>}
          {run.error.code === 'NO_FEASIBLE_ROUTE' && <p className="text-muted">Check the ports, the vessel draft and its size. <a className="ops-link" href={`#/ops/voyages/${voyage.id}/edit`}>Edit the voyage</a></p>}
        </ErrorNote>
      )}
      {voyage.status === 'DRAFT' && plan && !running && <Notice tone="warn">The voyage has changed since this plan was made. Run the plan again before selecting a route.</Notice>}
      {wantOld && voyage.latestPlan && <Notice>You are looking at the plan the selected route came from. <button type="button" className="ops-link" onClick={() => setShowLatest(true)}>Show the newer plan</button></Notice>}
      {wantOld && old.error && <ErrorNote error={old.error} onRetry={() => void old.reload()} />}
      {wantOld && old.loading && !old.data && <Loading label="Loading the plan" rows={5} />}
      {plan && (
        <div className="tabular flex flex-wrap items-center justify-between gap-3 text-muted">
          <span>Plan from {utc(plan.createdAt)}{plan.candidates[0] && ` · ${plan.candidates.length} ${plan.candidates.length === 1 ? 'route' : 'routes'}`}{voyage.fuelT !== null && voyage.selectedCandidateLabel ? ` · selected: ${voyage.selectedCandidateLabel}, ${tonnes(voyage.fuelT)}` : ''}</span>
          {canPlan && <button type="button" className="ops-btn ops-btn-sm" disabled={running} onClick={planAgain}>Run plan again</button>}
        </div>
      )}
      {plan && <PlanResult key={plan.id + plan.createdAt} voyage={voyage} plan={plan} onPlan={(p) => { setLocal(p); void reload(); }} onChanged={() => void reload()} />}
      {!plan && !running && !run?.error && !wantOld && (canPlan ? (
        <Empty title="No plan yet">
          <p>The plan compares several sea routes for {voyage.vesselName} by risk, fuel, time and cost, using the forecast for {utc(voyage.departureTime)} onwards.</p>
          <button type="button" className="ops-btn ops-btn-primary" onClick={planAgain}>Run plan</button>
        </Empty>
      ) : <Empty title="No plan was made for this voyage" />)}
    </div>
  );
}
