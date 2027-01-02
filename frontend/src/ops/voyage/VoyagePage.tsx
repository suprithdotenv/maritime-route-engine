import { useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { cancelVoyage, completeVoyage, deleteVoyage, getVoyage, startVoyage } from '../api/platform';
import type { Voyage } from '../api/types';
import { isoToUtcInput, num, parseNum, percent, untilDeparture, utc, utcInputToIso } from '../lib/format';
import { go, ops } from '../lib/opsRouter';
import { useLoad } from '../lib/useLoad';
import { Dialog, ErrorNote, Field, Loading, PageBody, Places, VoyageStatusBadge } from '../ui/kit';
import { MonitorView } from './MonitorView';
import { PlanView } from './PlanView';

type Action = 'start' | 'complete' | 'cancel' | 'delete';
const ACTION: Record<Action, { title: string; text: string; confirm: string; danger?: boolean }> = {
  start: { title: 'Start voyage', text: 'The voyage becomes active and its remaining route is checked on a schedule. Inputs and route can no longer be changed.', confirm: 'Start voyage' },
  complete: { title: 'Complete voyage', text: 'Monitoring stops. Actual figures are optional and help to check the predictions later.', confirm: 'Complete voyage' },
  cancel: { title: 'Cancel voyage', text: 'The voyage stays in the history as cancelled. This cannot be undone.', confirm: 'Cancel voyage', danger: true },
  delete: { title: 'Delete voyage', text: 'The voyage, its plans and its monitoring record are removed. This cannot be undone.', confirm: 'Delete voyage', danger: true },
};

function ActionDialog({ action, voyage, onClose, onDone }: { action: Action; voyage: Voyage; onClose: () => void; onDone: () => void }) {
  const a = ACTION[action];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [fuel, setFuel] = useState('');
  const [arrival, setArrival] = useState(() => isoToUtcInput(new Date().toISOString()));
  const fuelT = parseNum(fuel);
  const badFuel = fuelT !== null && !(fuelT >= 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (badFuel) return;
    setBusy(true);
    setError(null);
    try {
      if (action === 'start') await startVoyage(voyage.id);
      else if (action === 'cancel') await cancelVoyage(voyage.id);
      else if (action === 'delete') await deleteVoyage(voyage.id);
      else {
        const at = utcInputToIso(arrival);
        await completeVoyage(voyage.id, { ...(fuelT === null ? {} : { actualFuelT: fuelT }), ...(at ? { actualArrival: at } : {}) });
      }
      onDone();
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={a.title} onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-muted">{a.text}</p>
        {error && <ErrorNote error={error} />}
        {action === 'complete' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Fuel used, t" hint="Optional" error={badFuel ? 'Enter a number of tonnes' : null}>{(p) => <input {...p} className="field tabular" inputMode="decimal" value={fuel} onChange={(e) => setFuel(e.target.value)} />}</Field>
            <Field label="Arrival (UTC)" hint="Optional">{(p) => <input {...p} type="datetime-local" className="field tabular" value={arrival} onChange={(e) => setArrival(e.target.value)} />}</Field>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="ops-btn" onClick={onClose} disabled={busy}>Go back</button>
          <button type="submit" className={`ops-btn ${a.danger ? 'ops-btn-danger' : 'ops-btn-primary'}`} disabled={busy}>{busy ? 'Please wait…' : a.confirm}</button>
        </div>
      </form>
    </Dialog>
  );
}

export default function VoyagePage({ id, tab }: { id: string; tab?: string }) {
  const { data: voyage, error, reload } = useLoad((s) => getVoyage(id, s), id);
  const [action, setAction] = useState<Action | null>(null);
  if (!voyage) {
    return <PageBody>{error ? <ErrorNote title={error.status === 404 ? 'Voyage not found' : undefined} error={error} onRetry={error.status === 404 ? undefined : () => void reload()} /> : <Loading label="Loading the voyage" rows={6} />}</PageBody>;
  }
  const started = voyage.status === 'ACTIVE' || voyage.status === 'COMPLETED';
  const current = tab === 'plan' || tab === 'monitoring' ? tab : started ? 'monitoring' : 'plan';
  const editable = ['DRAFT', 'PLANNED', 'ROUTE_SELECTED'].includes(voyage.status);
  const facts = [
    voyage.vesselName,
    `departure ${utc(voyage.departureTime)}${editable ? ` (${untilDeparture(voyage.departureTime)})` : ''}`,
    voyage.speedKn !== null && num(voyage.speedKn, 1, 'kn'),
    voyage.loadFactor !== null && `${percent(voyage.loadFactor)} load`,
  ].filter(Boolean);
  return (
    <PageBody width="max-w-[92rem]">
      {error && <div className="mb-4"><ErrorNote title="The voyage could not be refreshed" error={error} onRetry={() => void reload()} /></div>}
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h1 className="text-xl font-semibold tracking-tight">{voyage.name}</h1><VoyageStatusBadge status={voyage.status} /></div>
          <p className="mt-1"><Places v={voyage} /></p>
          <p className="tabular text-muted">{facts.join(' · ')}</p>
          {voyage.selection?.overrideReason && <p className="mt-1 text-muted">Reason for not taking the recommendation: {voyage.selection.overrideReason}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {voyage.status === 'ROUTE_SELECTED' && <button type="button" className="ops-btn ops-btn-primary" onClick={() => setAction('start')}>Start voyage</button>}
          {voyage.status === 'ACTIVE' && <button type="button" className="ops-btn ops-btn-primary" onClick={() => setAction('complete')}>Complete</button>}
          {editable && <a className="ops-btn" href={ops('voyages', id, 'edit')}>Edit</a>}
          {(editable || voyage.status === 'ACTIVE') && <button type="button" className="ops-btn" onClick={() => setAction('cancel')}>Cancel voyage</button>}
          {voyage.status !== 'ACTIVE' && <button type="button" className="ops-btn ops-btn-danger" onClick={() => setAction('delete')}>Delete</button>}
        </div>
      </header>
      <nav aria-label="Voyage" className="mb-6 mt-4 flex gap-1 border-b border-line">
        {(['plan', 'monitoring'] as const).map((t) => (
          <a key={t} href={ops('voyages', id, t)} aria-current={current === t ? 'page' : undefined} className={`-mb-px border-b-2 px-3 py-2 font-medium ${current === t ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}>
            {t === 'plan' ? 'Plan' : 'Monitoring'}{t === 'monitoring' && voyage.openAlerts > 0 && ` (${voyage.openAlerts} open)`}
          </a>
        ))}
      </nav>
      {current === 'plan' ? <PlanView voyage={voyage} reload={reload} />
        : started || voyage.status === 'CANCELLED' ? <MonitorView voyage={voyage} reload={reload} />
          : <p className="text-muted">Monitoring begins when the voyage is started. Select a route first, then use “Start voyage”.</p>}
      {action && <ActionDialog action={action} voyage={voyage} onClose={() => setAction(null)} onDone={() => { setAction(null); if (action === 'delete') go(ops('voyages')); else void reload(); }} />}
    </PageBody>
  );
}
