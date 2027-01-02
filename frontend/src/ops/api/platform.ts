import { client, type CallOptions } from './client';
import type {
  Dashboard, DataSource, Monitoring, Page, Plan, Priorities, SecurityArea, ServiceState, User, Vessel, VesselInput, Voyage, VoyageInput,
  VoyageStatus, VoyageSummary,
} from './types';

/** nginx cuts the connection at 180 s; stop just before so the message is ours. */
export const PLAN_TIMEOUT_MS = 175_000;

const { request } = client;
const id = encodeURIComponent;
const get = <T>(path: string, opts?: CallOptions) => request<T>('GET', path, undefined, opts);

export const patchMe = (body: { displayName?: string; priorities?: Priorities }) => request<User>('PATCH', '/me', body);
export const changePassword = (currentPassword: string, newPassword: string) => request<void>('POST', '/me/password', { currentPassword, newPassword });

export const listVessels = async (signal?: AbortSignal): Promise<Vessel[]> => {
  const r = await get<Vessel[] | { items: Vessel[] }>('/vessels', { signal });
  return Array.isArray(r) ? r : r.items;
};
export const createVessel = (body: VesselInput) => request<Vessel>('POST', '/vessels', body);
export const updateVessel = (vesselId: string, body: VesselInput) => request<Vessel>('PUT', `/vessels/${id(vesselId)}`, body);
export const deleteVessel = (vesselId: string) => request<void>('DELETE', `/vessels/${id(vesselId)}`);

export function listVoyages(q: { status?: VoyageStatus | null; page?: number; size?: number }, signal?: AbortSignal) {
  const sp = new URLSearchParams();
  if (q.status) sp.set('status', q.status);
  sp.set('page', String(q.page ?? 0));
  sp.set('size', String(q.size ?? 20));
  return get<Page<VoyageSummary>>(`/voyages?${sp}`, { signal });
}
export const createVoyage = (body: VoyageInput) => request<Voyage>('POST', '/voyages', body);
export const getVoyage = (v: string, signal?: AbortSignal) => get<Voyage>(`/voyages/${id(v)}`, { signal });
export const updateVoyage = (v: string, body: VoyageInput) => request<Voyage>('PATCH', `/voyages/${id(v)}`, body);
export const deleteVoyage = (v: string) => request<void>('DELETE', `/voyages/${id(v)}`);

export const runPlan = (v: string) => request<Plan>('POST', `/voyages/${id(v)}/plan`, undefined, { timeoutMs: PLAN_TIMEOUT_MS });
export const getPlan = (v: string, planId: string, signal?: AbortSignal) => get<Plan>(`/voyages/${id(v)}/plans/${id(planId)}`, { signal });
export const rescore = (v: string, priorities: Priorities) => request<Plan>('POST', `/voyages/${id(v)}/rescore`, { priorities }, { timeoutMs: 60_000 });
export const selectCandidate = (v: string, body: { planId: string; candidateId: string; acknowledgeLimitations: true; overrideReason?: string }) =>
  request<unknown>('POST', `/voyages/${id(v)}/select`, body);

export const startVoyage = (v: string) => request<unknown>('POST', `/voyages/${id(v)}/start`);
export const reportPosition = (v: string, body: { lon: number; lat: number; reportedAt: string; speedKn?: number }) =>
  request<unknown>('POST', `/voyages/${id(v)}/positions`, body, { timeoutMs: 60_000 });
export const recheck = (v: string) => request<unknown>('POST', `/voyages/${id(v)}/monitor`, undefined, { timeoutMs: PLAN_TIMEOUT_MS });
export const getMonitoring = (v: string, signal?: AbortSignal) => get<Monitoring>(`/voyages/${id(v)}/monitoring`, { signal });
export const completeVoyage = (v: string, body: { actualFuelT?: number; actualArrival?: string }) => request<unknown>('POST', `/voyages/${id(v)}/complete`, body);
export const cancelVoyage = (v: string) => request<unknown>('POST', `/voyages/${id(v)}/cancel`);

export const acknowledgeAlert = (a: string) => request<unknown>('POST', `/alerts/${id(a)}/acknowledge`);
export const getDashboard = (signal?: AbortSignal) => get<Dashboard>('/dashboard', { signal });
export const getSecurityAreas = (signal?: AbortSignal) => get<{ items: SecurityArea[]; sources: DataSource[] }>('/security/areas', { signal });
export const getSystemStatus = (signal?: AbortSignal) => get<{ services: ServiceState[] }>('/system/status', { signal });
