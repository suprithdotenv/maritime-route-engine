import { useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { acknowledgeAlert } from '../api/platform';
import type { Alert } from '../api/types';
import { age, utc } from '../lib/format';
import { ALERT_LABEL } from '../lib/labels';
import { ops } from '../lib/opsRouter';
import { ErrorNote, SeverityTag } from './kit';

/** Needs attention: neither acknowledged nor gone. */
const open = (a: Alert) => !a.acknowledgedAt && !a.resolvedAt;
const RANK = { CRITICAL: 0, WARNING: 1, INFO: 2 };

/** Open alerts first, worst first, newest first. */
export function AlertList({ alerts, onChanged, empty, showVoyage = false }: { alerts: Alert[]; onChanged: () => void; empty: string; showVoyage?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  if (!alerts.length) return <p className="text-muted">{empty}</p>;
  const sorted = [...alerts].sort((a, b) =>
    Number(open(b)) - Number(open(a)) || RANK[a.severity] - RANK[b.severity] || b.createdAt.localeCompare(a.createdAt));
  const ack = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await acknowledgeAlert(id);
      onChanged();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {error && <div className="mb-3"><ErrorNote error={error} /></div>}
      <ul className="divide-y divide-line">
        {sorted.map((a) => (
          <li key={a.id} className={`py-3 first:pt-0 last:pb-0 ${open(a) ? '' : 'text-muted'}`}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 text-[0.8125rem]">
              <span className="inline-flex items-center gap-2"><SeverityTag severity={a.severity} /><span className="text-muted">{ALERT_LABEL[a.type] ?? a.type}</span></span>
              <time className="text-muted" dateTime={a.createdAt} title={utc(a.createdAt)}>{age(a.createdAt)}</time>
            </div>
            <p className="mt-1 font-semibold">{a.title}</p>
            <p className="text-muted">{a.message}</p>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              {showVoyage ? <a className="ops-link min-w-0 truncate" href={ops('voyages', a.voyageId, 'monitoring')}>{a.voyageName}</a> : <span />}
              {a.resolvedAt ? <span className="text-[0.8125rem]">Resolved {utc(a.resolvedAt)}</span>
                : a.acknowledgedAt ? <span className="text-[0.8125rem]">Acknowledged {utc(a.acknowledgedAt)}</span>
                : <button type="button" className="ops-btn ops-btn-sm" disabled={busy === a.id} onClick={() => void ack(a.id)} aria-label={`Acknowledge: ${a.title}`}>{busy === a.id ? 'Saving…' : 'Acknowledge'}</button>}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
