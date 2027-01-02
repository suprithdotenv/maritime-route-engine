import { useSyncExternalStore } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { runPlan } from '../api/platform';
import type { Plan } from '../api/types';

export interface PlanRun {
  startedAt: number;
  error: ApiError | null;
  plan: Plan | null;
}

// Kept outside the page so a calculation is still shown as running after visiting another page.
const runs = new Map<string, PlanRun>();
const listeners = new Set<() => void>();
const put = (voyageId: string, run: PlanRun | null) => {
  if (run) runs.set(voyageId, run);
  else runs.delete(voyageId);
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};

export function startPlan(voyageId: string) {
  const current = runs.get(voyageId);
  if (current && !current.error && !current.plan) return;
  const startedAt = Date.now();
  put(voyageId, { startedAt, error: null, plan: null });
  runPlan(voyageId).then(
    (plan) => put(voyageId, { startedAt, error: null, plan }),
    (e) => put(voyageId, { startedAt, error: toApiError(e), plan: null }),
  );
}

export const clearPlanRun = (voyageId: string) => put(voyageId, null);
export const usePlanRun = (voyageId: string) => useSyncExternalStore(subscribe, () => runs.get(voyageId) ?? null);
