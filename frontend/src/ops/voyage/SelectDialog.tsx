import { useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { selectCandidate } from '../api/platform';
import type { Plan, PlanCandidate } from '../api/types';
import { Dialog, ErrorNote, Field, Notice } from '../ui/kit';

const STANDARD = 'This is decision support, not navigation advice. Check the route against official charts, notices to mariners and the vessel’s own limits.';

/** Choosing a route needs the limitations acknowledged, and a reason when it is not the recommended one. */
export function SelectDialog({ plan, candidate, onClose, onDone }: { plan: Plan; candidate: PlanCandidate; onClose: () => void; onDone: () => void }) {
  const [ack, setAck] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const override = plan.recommendation.candidateId !== candidate.id;
  const recommended = plan.candidates.find((c) => c.id === plan.recommendation.candidateId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await selectCandidate(plan.voyageId, { planId: plan.id, candidateId: candidate.id, acknowledgeLimitations: true, ...(override ? { overrideReason: reason.trim() } : {}) });
      onDone();
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  return (
    <Dialog title={`Select ${candidate.label}`} onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        {error && <ErrorNote error={error} />}
        {!candidate.feasible && (
          <Notice tone="warn"><p className="font-semibold">This route breaks a hard limit</p>{candidate.violations.map((v) => <p key={v}>{v}</p>)}</Notice>
        )}
        <div>
          <h3 className="font-medium text-muted">Limitations</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5 marker:text-faint">{[STANDARD, ...plan.limitations, ...candidate.warnings].map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
        {override && (
          <Field label="Reason for this choice" hint={recommended ? `The recommendation is ${recommended.label}. The reason is stored with the voyage.` : 'No route is recommended. The reason is stored with the voyage.'}>
            {(p) => <textarea {...p} className="field" rows={3} required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        )}
        <label className="flex items-start gap-2.5">
          <input type="checkbox" required checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
          <span>I have read these limitations. The master has final authority over the route.</span>
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="ops-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="ops-btn ops-btn-primary" disabled={busy || !ack || (override && !reason.trim())}>{busy ? 'Selecting…' : 'Select route'}</button>
        </div>
      </form>
    </Dialog>
  );
}
