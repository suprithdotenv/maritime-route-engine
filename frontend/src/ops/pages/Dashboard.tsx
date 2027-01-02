import { Suspense, lazy, useMemo } from 'react';
import { getDashboard, getMonitoring, getPlan, getSystemStatus, getVoyage, listVoyages } from '../api/platform';
import type { PlanCandidate, VoyageSummary } from '../api/types';
import { nm, tonnes, untilDeparture, utc } from '../lib/format';
import { go, ops } from '../lib/opsRouter';
import { useLoad } from '../lib/useLoad';
import type { MapLine, MapPoint } from '../map/OpsMap';
import { AlertList } from '../ui/AlertList';
import { Empty, ErrorNote, Loading, Notice, Places, RiskBadge, Section, ServiceList, VoyageStatusBadge } from '../ui/kit';

const OpsMap = lazy(() => import('../map/OpsMap'));
const MAX_ON_MAP = 10;

interface Underway {
  id: string;
  name: string;
  route: PlanCandidate | null;
  position: { lon: number; lat: number; reported: boolean; at: string } | null;
}

/** Selected route and last known position of one active voyage (the dashboard call carries neither). */
async function loadUnderway(v: VoyageSummary, signal: AbortSignal): Promise<Underway> {
  const [voyage, mon] = await Promise.all([getVoyage(v.id, signal), getMonitoring(v.id, signal).catch(() => null)]);
  const sel = voyage.selection;
  const plan = sel ? (voyage.latestPlan?.id === sel.planId ? voyage.latestPlan : await getPlan(v.id, sel.planId, signal)) : null;
  const report = mon?.positions.reduce<{ lon: number; lat: number; reportedAt: string } | null>((a, b) => (!a || b.reportedAt > a.reportedAt ? b : a), null);
  const snap = mon?.snapshots.reduce<(typeof mon.snapshots)[number] | null>((a, b) => (b.position && (!a || b.at > a.at) ? b : a), null);
  const position = snap?.position && (!report || snap.at > report.reportedAt)
    ? { lon: snap.position.lon, lat: snap.position.lat, reported: snap.position.source === 'REPORTED', at: snap.at }
    : report ? { lon: report.lon, lat: report.lat, reported: true, at: report.reportedAt } : null;
  return { id: v.id, name: v.name, route: plan?.candidates.find((c) => c.id === sel?.candidateId) ?? null, position };
}

async function loadDepartures(signal: AbortSignal): Promise<VoyageSummary[]> {
  const pages = await Promise.all([listVoyages({ status: 'ROUTE_SELECTED', size: 50 }, signal), listVoyages({ status: 'PLANNED', size: 50 }, signal)]);
  return pages.flatMap((p) => p.items).sort((a, b) => a.departureTime.localeCompare(b.departureTime));
}

export default function Dashboard() {
  const dash = useLoad((s) => getDashboard(s), 'dashboard', 60_000);
  const departures = useLoad(loadDepartures, 'departures', 120_000);
  const status = useLoad((s) => getSystemStatus(s), 'status', 60_000);
  const active = useMemo(() => dash.data?.activeVoyages ?? [], [dash.data]);
  const onMap = active.slice(0, MAX_ON_MAP);
  const underway = useLoad(
    async (s) => (await Promise.allSettled(onMap.map((v) => loadUnderway(v, s)))).flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])),
    onMap.map((v) => `${v.id}@${v.updatedAt}`).join(),
  );
  const lines = useMemo<MapLine[]>(() => (underway.data ?? []).flatMap((u) => (u.route ? [{ id: u.id, label: u.name, coordinates: u.route.coordinates, strong: true }] : [])), [underway.data]);
  const points = useMemo<MapPoint[]>(() => (underway.data ?? []).flatMap((u) => (u.position ? [{
    key: u.id, lon: u.position.lon, lat: u.position.lat, className: `ops-ship ${u.position.reported ? '' : 'ops-ship-estimated'}`,
    title: `${u.name}: ${u.position.reported ? 'reported' : 'estimated'} position, ${utc(u.position.at)}`,
  }] : [])), [underway.data]);
  const undrawn = underway.data ? onMap.length - lines.length : 0;
  const nothing = dash.data && dash.data.counts.voyages === 0;

  return (
    <div className="scrollbar-thin flex h-full flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      <h1 className="sr-only">Operations overview</h1>
      <div className="relative h-[46vh] min-h-64 shrink-0 bg-deep lg:h-full lg:flex-1">
        <Suspense fallback={<div className="flex h-full items-center justify-center text-muted">Loading the map…</div>}>
          <OpsMap label="Map of active voyages" lines={lines} points={points} onLine={(id) => go(ops('voyages', id, 'monitoring'))} fitKey={lines.map((l) => l.id).join()} />
        </Suspense>
        {dash.data && (
          <div className="pointer-events-none absolute bottom-8 left-2 z-10 max-w-[75%] rounded-lg bg-panel/95 px-3 py-2 text-[0.8125rem] lg:bottom-auto lg:left-3 lg:top-3">
            {active.length === 0 ? 'No voyage is active.' : underway.loading && !underway.data ? 'Loading routes…' : (
              <>
                <p>{lines.length} active {lines.length === 1 ? 'route' : 'routes'}</p>
                <p className="text-muted">White dots are reported positions, dark dots are estimates.</p>
                {undrawn > 0 && <p className="text-warn">{undrawn} could not be drawn.</p>}
                {active.length > MAX_ON_MAP && <p className="text-muted">The first {MAX_ON_MAP} of {active.length} are drawn.</p>}
              </>
            )}
          </div>
        )}
      </div>
      <div className="scrollbar-thin space-y-7 border-line bg-panel p-4 sm:p-5 lg:w-[25rem] lg:overflow-y-auto lg:border-l">
        <a className="ops-btn ops-btn-primary w-full" href={ops('voyages', 'new')}>New voyage</a>
        {dash.error && (dash.data ? <Notice tone="warn">The last update failed: {dash.error.message}</Notice> : <ErrorNote error={dash.error} onRetry={() => void dash.reload()} />)}
        {!dash.data && !dash.error && <Loading label="Loading the overview" rows={6} />}
        {nothing && (
          <Empty title="No voyages yet"><p>{dash.data!.counts.vessels === 0 ? <>Start by <a className="ops-link" href={ops('vessels', 'new')}>adding a vessel</a>, then create a voyage for it.</> : 'Create a voyage to compare routes for it.'}</p></Empty>
        )}
        {dash.data && !nothing && (
          <>
            <Section title={`Open alerts${dash.data.openAlerts.length ? ` (${dash.data.counts.alerts})` : ''}`}>
              <AlertList alerts={dash.data.openAlerts} showVoyage onChanged={() => void dash.reload()} empty="No open alerts." />
            </Section>
            <Section title="Active voyages">
              {active.length === 0 ? <p className="text-muted">None at the moment.</p> : (
                <ul className="divide-y divide-line">
                  {active.map((v) => (
                    <li key={v.id} className="py-2.5 first:pt-0 last:pb-0">
                      <a className="ops-link font-semibold" href={ops('voyages', v.id, 'monitoring')}>{v.name}</a>
                      <p className="text-muted">{v.vesselName} · <Places v={v} /></p>
                      <p className="tabular flex flex-wrap items-center gap-x-4"><RiskBadge score={v.riskScore} /><span className="text-muted">{nm(v.distanceNm)}, {tonnes(v.fuelT)} fuel</span></p>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title="Next departures" aside={<a className="ops-link" href={ops('voyages')}>All voyages</a>}>
              {departures.error && <ErrorNote error={departures.error} onRetry={() => void departures.reload()} />}
              {departures.loading && !departures.data && <Loading label="Loading departures" />}
              {departures.data && (departures.data.length === 0 ? <p className="text-muted">No planned departures.</p> : (
                <ul className="divide-y divide-line">
                  {departures.data.slice(0, 6).map((v) => (
                    <li key={v.id} className="py-2.5 first:pt-0 last:pb-0">
                      <div className="flex items-center justify-between gap-3"><a className="ops-link min-w-0 font-semibold" href={ops('voyages', v.id)}>{v.name}</a><VoyageStatusBadge status={v.status} /></div>
                      <p className="tabular text-muted">{utc(v.departureTime)}, {untilDeparture(v.departureTime)}</p>
                    </li>
                  ))}
                </ul>
              ))}
            </Section>
          </>
        )}
        <Section title="Service status">
          {status.data ? <ServiceList services={status.data.services} /> : status.error ? <p className="text-danger">Status could not be loaded: {status.error.message}</p> : <Loading label="Loading service status" />}
          {status.data && status.error && <p className="mt-2 text-warn">This status may be out of date.</p>}
        </Section>
      </div>
    </div>
  );
}
