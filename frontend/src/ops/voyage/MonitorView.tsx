import { Suspense, lazy, useMemo, useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { getMonitoring, getPlan, recheck, reportPosition } from '../api/platform';
import type { Monitoring, Voyage } from '../api/types';
import { TrendChart } from '../charts/TrendChart';
import { age, isoToUtcInput, metres, nm, num, parseNum, tonnes, utc, utcInputToIso, windKn } from '../lib/format';
import { useLoad } from '../lib/useLoad';
import { MetricLegend } from '../map/MetricLegend';
import type { MapPoint } from '../map/OpsMap';
import { AlertList } from '../ui/AlertList';
import { Empty, ErrorNote, Field, Loading, Notice, RiskBadge, Section, SourceList } from '../ui/kit';

const OpsMap = lazy(() => import('../map/OpsMap'));

function PositionForm({ voyageId, onDone }: { voyageId: string; onDone: () => void }) {
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [at, setAt] = useState(() => isoToUtcInput(new Date().toISOString()));
  const [speed, setSpeed] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [tried, setTried] = useState(false);
  const inRange = (s: string, limit: number) => { const v = parseNum(s); return v !== null && Math.abs(v) <= limit; };
  const iso = utcInputToIso(at);
  const errors = {
    lat: inRange(lat, 90) ? null : 'Enter −90 to 90',
    lon: inRange(lon, 180) ? null : 'Enter −180 to 180',
    at: !iso ? 'Enter a time' : Date.parse(iso) > Date.now() + 300_000 ? 'This time is in the future' : null,
    speed: speed.trim() === '' || (inRange(speed, 40) && parseNum(speed)! >= 0) ? null : 'Enter 0 to 40',
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    setSent(false);
    if (Object.values(errors).some(Boolean)) return;
    setBusy(true);
    setError(null);
    try {
      const kn = parseNum(speed);
      await reportPosition(voyageId, { lat: parseNum(lat)!, lon: parseNum(lon)!, reportedAt: iso!, ...(kn === null ? {} : { speedKn: kn }) });
      setSent(true);
      setTried(false);
      setLat('');
      setLon('');
      setSpeed('');
      onDone();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };
  const show = (k: keyof typeof errors) => (tried ? errors[k] : null);
  return (
    <form onSubmit={submit} noValidate className="space-y-3">
      {error && <ErrorNote error={error} />}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Latitude" error={show('lat')} hint="South is negative">{(p) => <input {...p} className="field tabular" inputMode="text" placeholder="12.450" value={lat} onChange={(e) => setLat(e.target.value)} />}</Field>
        <Field label="Longitude" error={show('lon')} hint="West is negative">{(p) => <input {...p} className="field tabular" inputMode="text" placeholder="58.210" value={lon} onChange={(e) => setLon(e.target.value)} />}</Field>
      </div>
      <Field label="Time (UTC)" error={show('at')}>{(p) => <input {...p} type="datetime-local" className="field tabular" value={at} onChange={(e) => setAt(e.target.value)} />}</Field>
      <Field label="Speed, kn (optional)" error={show('speed')}>{(p) => <input {...p} className="field tabular" inputMode="decimal" value={speed} onChange={(e) => setSpeed(e.target.value)} />}</Field>
      <button type="submit" className="ops-btn w-full" disabled={busy}>{busy ? 'Reporting…' : 'Report position'}</button>
      {sent && <p role="status" className="text-ok">Position reported.</p>}
    </form>
  );
}

/** Monitoring tab: where the ship is, what changed, and what needs attention. */
export function MonitorView({ voyage, reload }: { voyage: Voyage; reload: () => Promise<void> }) {
  const active = voyage.status === 'ACTIVE';
  const mon = useLoad<Monitoring>((s) => getMonitoring(voyage.id, s), voyage.id, active ? 60_000 : undefined);
  const sel = voyage.selection;
  const inLatest = sel && voyage.latestPlan?.id === sel.planId ? voyage.latestPlan : null;
  const loaded = useLoad(async (s) => (sel && !inLatest ? getPlan(voyage.id, sel.planId, s) : null), sel?.planId ?? '-');
  const route = (inLatest ?? loaded.data)?.candidates.find((c) => c.id === sel?.candidateId) ?? null;
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<ApiError | null>(null);

  const snapshots = useMemo(() => [...(mon.data?.snapshots ?? [])].sort((a, b) => b.at.localeCompare(a.at)), [mon.data]);
  const latest = snapshots[0];
  const points = useMemo<MapPoint[]>(() => {
    const reports = [...(mon.data?.positions ?? [])].sort((a, b) => a.reportedAt.localeCompare(b.reportedAt));
    const track: MapPoint[] = reports.map((p, i) => ({ key: `p${i}`, lon: p.lon, lat: p.lat, className: 'ops-ship', title: `Reported position, ${utc(p.reportedAt)}` }));
    const now = latest?.position;
    if (now?.source === 'ESTIMATED') track.push({ key: 'now', lon: now.lon, lat: now.lat, className: 'ops-ship ops-ship-estimated', title: `Estimated position, ${utc(latest.at)}` });
    return [
      { key: 'o', ...voyage.origin, className: 'viq-marker viq-marker-origin', text: 'A', title: `Origin: ${voyage.origin.name}` },
      { key: 'd', ...voyage.destination, className: 'viq-marker viq-marker-dest', text: 'B', title: `Destination: ${voyage.destination.name}` },
      ...track,
    ];
  }, [mon.data, latest, voyage.origin, voyage.destination]);

  const check = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      await recheck(voyage.id);
      await Promise.all([mon.reload(), reload()]);
    } catch (e) {
      setCheckError(toApiError(e));
    } finally {
      setChecking(false);
    }
  };
  const changed = () => { void mon.reload(); void reload(); };

  if (!mon.data) return mon.error ? <ErrorNote error={mon.error} onRetry={() => void mon.reload()} /> : <Loading label="Loading monitoring" rows={6} />;
  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_23rem]">
      <div className="min-w-0 space-y-8">
        {mon.error && <Notice tone="warn">The latest update failed: {mon.error.message} Showing earlier data.</Notice>}
        <div>
          <div className="relative h-[min(52vh,480px)] min-h-72 overflow-hidden rounded-t-lg border border-line bg-deep">
            <Suspense fallback={<div className="flex h-full items-center justify-center text-muted">Loading the map…</div>}>
              <OpsMap label="Map of the selected route and reported positions" embedded focus={route} metric="risk" points={points} fitKey={`${voyage.id}-${route?.id ?? ''}`} />
            </Suspense>
          </div>
          <div className="space-y-1.5 rounded-b-lg border border-t-0 border-line bg-panel p-3">
            {route ? <MetricLegend metric="risk" hasMissing={route.segments.some((s) => s.riskScore === null)} /> : <p className="text-muted">{loaded.loading ? 'Loading the route…' : loaded.error ? `The route could not be loaded: ${loaded.error.message}` : 'No route selected.'}</p>}
            <p className="text-[0.8125rem] text-muted">Risk as planned. Filled dots are positions reported by the master, a dark dot is an estimate. No AIS is used.</p>
          </div>
        </div>
        <Section title="Remaining voyage" aside={active && <button type="button" className="ops-btn ops-btn-sm" disabled={checking} onClick={() => void check()}>{checking ? 'Checking…' : 'Check now'}</button>}>
          {checking && <p role="status" className="mb-3 text-muted">Fetching the forecast and recalculating risk for the remaining route. This can take a minute or two.</p>}
          {checkError && <div className="mb-3"><ErrorNote title="The check failed" error={checkError} /></div>}
          {latest ? (
            <>
              <dl className="tabular grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
                {([
                  ['Remaining', nm(latest.remainingNm)], ['Arrival', utc(latest.eta)], ['Risk ahead', <RiskBadge key="r" score={latest.riskScore} />],
                  ['Highest waves ahead', metres(latest.maxWaveHeightM)], ['Strongest wind ahead', windKn(latest.maxWindSpeedMs)], ['Fuel to go', tonnes(latest.fuelRemainingT)],
                ] as [string, React.ReactNode][]).map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="text-base font-semibold">{v}</dd></div>)}
              </dl>
              <p className="mt-3 text-muted">Checked {age(latest.at)}, from {latest.position ? `${latest.position.source === 'REPORTED' ? 'a reported' : 'an estimated'} position` : 'an unknown position'}.</p>
            </>
          ) : <Empty title="No checks yet">{active && <p>Conditions are checked on a schedule. Use “Check now” for the first result.</p>}</Empty>}
        </Section>
        {snapshots.length > 0 && (
          <Section title="Checks over time">
            <TrendChart snapshots={snapshots} />
            <div className="scrollbar-thin mt-4 max-h-96 overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Checks table">
              <table className="ops-table">
                <thead className="sticky top-0 bg-panel"><tr>{['Time', 'Changes', 'Remaining', 'Risk', 'Waves', 'Wind', 'Arrival'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
                <tbody>
                  {snapshots.map((s) => (
                    <tr key={s.id}>
                      <th scope="row" className="whitespace-nowrap">{utc(s.at)}</th>
                      <td className="min-w-56">{s.changes.length ? s.changes.map((c) => <span key={c} className="block">{c}</span>) : <span className="text-muted">No material change</span>}</td>
                      <td className="whitespace-nowrap">{nm(s.remainingNm)}</td><td className="whitespace-nowrap">{num(s.riskScore)}</td><td className="whitespace-nowrap">{metres(s.maxWaveHeightM)}</td>
                      <td className="whitespace-nowrap">{windKn(s.maxWindSpeedMs)}</td><td className="whitespace-nowrap">{utc(s.eta)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        )}
      </div>
      <div className="space-y-8">
        <Section title="Alerts"><AlertList alerts={mon.data.alerts} onChanged={changed} empty="No alerts for this voyage." /></Section>
        {active && <Section title="Report position"><PositionForm voyageId={voyage.id} onDone={changed} /></Section>}
        {latest && <Section title="Data sources"><SourceList sources={latest.sources} /></Section>}
      </div>
    </div>
  );
}
