// Typed client for the VoyageIQ API v1 (FastAPI, prefix /api/v1).
// All failures are surfaced as ApiError, parsed from the {"error": {code, message, details}} envelope.
import type {
  CandidateSetResponse,
  CandidatesRequest,
  ErrorResponse,
  EvaluateRequest,
  EvaluateResponse,
  MetaResponse,
  Port,
  PortListResponse,
  ReadinessResponse,
  RerouteRequest,
  ValidateRequest,
  ValidationResponse,
  Vessel,
  VesselIn,
  ZoneCreate,
  ZoneDefinition,
  ZoneOut,
  ZoneUpdate,
} from '../types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
const V1 = `${API_BASE}/api/v1`;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

function isEnvelope(body: unknown): body is ErrorResponse {
  if (!body || typeof body !== 'object') return false;
  const err = (body as { error?: unknown }).error;
  return !!err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string';
}

/** Normalise anything thrown by fetch/JSON parsing into an ApiError. */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  return new ApiError(0, 'CLIENT_ERROR', msg);
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Abort after this many milliseconds (default: 20 s for reads, 150 s for route computations). */
  timeoutMs?: number;
  /** Retries for transient failures (network error, 502/503/504). Default: 2 for GET, 0 otherwise. */
  retries?: number;
}

export const ROUTE_TIMEOUT_MS = 150_000; // server budget 60 s + queue wait up to 75 s + transfer margin
const READ_TIMEOUT_MS = 20_000;
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });

/** fetch with a timeout that also honours the caller's AbortSignal. */
export async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if (timedOut) {
      throw new ApiError(0, 'TIMEOUT', `The server did not answer within ${Math.round(timeoutMs / 1000)} s. It may be busy; please try again.`);
    }
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', 'The VoyageIQ server could not be reached. Check your internet connection and try again.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function retryAfterMs(res: Response, details: Record<string, unknown>): number | null {
  const h = Number(res.headers.get('Retry-After'));
  if (Number.isFinite(h) && h > 0) return h * 1000;
  const d = details?.retry_after_s;
  return typeof d === 'number' && d > 0 ? d * 1000 : null;
}

export async function parseError(res: Response, parsed: unknown): Promise<ApiError> {
  const rid = res.headers.get('X-Request-ID') ?? undefined;
  if (isEnvelope(parsed)) {
    // The route engine sends request_id, the platform backend requestId.
    const { code, message, details, request_id, requestId } = parsed.error;
    return new ApiError(res.status, code, message, details ?? {}, request_id ?? requestId ?? rid);
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return new ApiError(res.status, `HTTP_${res.status}`, 'The VoyageIQ server is temporarily unavailable (it may be restarting). Please try again in a minute.', {}, rid);
  }
  if (res.status === 413) return new ApiError(413, 'PAYLOAD_TOO_LARGE', 'The request is too large for the server.', {}, rid);
  return new ApiError(res.status, `HTTP_${res.status}`, `Unexpected response from the server (HTTP ${res.status}).`, {}, rid);
}

const TRANSIENT = new Set([502, 503, 504]);

async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  const isRead = method === 'GET';
  const retries = opts.retries ?? (isRead ? 2 : 0);
  const timeoutMs = opts.timeoutMs ?? READ_TIMEOUT_MS;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchWithTimeout(`${V1}${path}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }, timeoutMs, opts.signal);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK_ERROR' && attempt < retries) {
        await sleep(500 * 3 ** attempt, opts.signal);
        continue;
      }
      throw e;
    }
    if (res.status === 204) return undefined as T;

    const text = await res.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
    }
    if (!res.ok) {
      const err = await parseError(res, parsed);
      const wait = retryAfterMs(res, err.details);
      // Reads: retry transient failures. Writes/computations: retry once only when the engine said it is busy
      // and asked for a short wait (the request was never started, so repeating it is safe).
      const busyRetry = err.code === 'ENGINE_BUSY' && attempt === 0 && wait !== null && wait <= 15_000;
      if ((isRead && TRANSIENT.has(res.status) && attempt < retries) || busyRetry) {
        await sleep(wait ?? 500 * 3 ** attempt, opts.signal);
        continue;
      }
      throw err;
    }
    if (parsed === undefined) {
      throw new ApiError(res.status, 'BAD_RESPONSE', 'The server returned a response that is not valid JSON.');
    }
    return parsed as T;
  }
}

// ------------------------------------------------------------------ health
export interface HealthResult {
  httpStatus: number;
  body: ReadinessResponse;
}

/** GET /api/v1/health. A 503 carries a ReadinessResponse body (status "not_ready"), not an error. */
export async function getHealth(signal?: AbortSignal): Promise<HealthResult> {
  const res = await fetchWithTimeout(`${V1}/health`, {}, 10_000, signal);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if ((res.ok || res.status === 503) && body && typeof body === 'object' && 'status' in body && 'checks' in body) {
    return { httpStatus: res.status, body: body as ReadinessResponse };
  }
  if (isEnvelope(body)) {
    throw new ApiError(res.status, body.error.code, body.error.message, body.error.details ?? {});
  }
  throw new ApiError(res.status, `HTTP_${res.status}`,
    res.status >= 500
      ? 'The VoyageIQ server is temporarily unavailable (it may be restarting).'
      : `Health endpoint returned an unexpected payload (HTTP ${res.status}).`);
}

// ------------------------------------------------------------------- ports
export function listPorts(q?: string, limit = 50, signal?: AbortSignal): Promise<PortListResponse> {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set('q', q.trim());
  params.set('limit', String(limit));
  return request<PortListResponse>('GET', `/ports?${params.toString()}`, undefined, { signal });
}

export interface PortIndexEntry {
  id: string;
  name: string;
  country: string;
  lon: number;
  lat: number;
  category: string | null;
  harbor_size: string | null;
  region: string;
}

/** Every catalogue port in compact form (GET /api/v1/ports/index), for map display. */
export async function getPortIndex(signal?: AbortSignal): Promise<{ version: string; ports: PortIndexEntry[] }> {
  const r = await request<{ catalogue_version: string; fields: string[]; rows: unknown[][] }>('GET', '/ports/index', undefined, { signal });
  const ports = r.rows.map((row) => Object.fromEntries(r.fields.map((f, i) => [f, row[i]])) as unknown as PortIndexEntry);
  return { version: r.catalogue_version, ports };
}

export function getPort(id: string, signal?: AbortSignal): Promise<Port> {
  return request<Port>('GET', `/ports/${encodeURIComponent(id)}`, undefined, { signal });
}

export function searchPorts(params: { q?: string; category?: string; region?: string; country?: string; limit?: number }, signal?: AbortSignal): Promise<PortListResponse> {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
  return request<PortListResponse>('GET', `/ports?${sp.toString()}`, undefined, { signal });
}

// ------------------------------------------------------------------ routes
export function getCandidates(body: CandidatesRequest): Promise<CandidateSetResponse> {
  return request<CandidateSetResponse>('POST', '/routes/candidates', body, { timeoutMs: ROUTE_TIMEOUT_MS });
}

export function validateRoute(body: ValidateRequest): Promise<ValidationResponse> {
  return request<ValidationResponse>('POST', '/routes/validate', body, { timeoutMs: ROUTE_TIMEOUT_MS });
}

export function reroute(body: RerouteRequest): Promise<CandidateSetResponse> {
  return request<CandidateSetResponse>('POST', '/routes/reroute', body, { timeoutMs: ROUTE_TIMEOUT_MS });
}

// ------------------------------------------------------------------- zones
export function listZones(includeInactive = true): Promise<ZoneOut[]> {
  return request<ZoneOut[]>('GET', `/constraints/exclusion-zones?include_inactive=${includeInactive}`);
}

export function createZone(body: ZoneCreate): Promise<ZoneOut> {
  return request<ZoneOut>('POST', '/constraints/exclusion-zones', body);
}

export function updateZone(id: string, body: ZoneUpdate): Promise<ZoneOut> {
  return request<ZoneOut>('PATCH', `/constraints/exclusion-zones/${encodeURIComponent(id)}`, body);
}

/** Effective geometry of a zone without saving it (for zones kept in this browser). */
export function previewZone(body: ZoneDefinition): Promise<{ spec: Record<string, unknown>; geometry: ZoneOut['geometry'] }> {
  return request('POST', '/constraints/exclusion-zones/preview', body);
}

export function deleteZone(id: string): Promise<void> {
  return request<void>('DELETE', `/constraints/exclusion-zones/${encodeURIComponent(id)}`);
}

// -------------------------------------------------------------------- meta
export function getMeta(): Promise<MetaResponse> {
  return request<MetaResponse>('GET', '/meta');
}

// ----------------------------------------------------------------- vessels
export function listVessels(): Promise<Vessel[]> {
  return request<Vessel[]>('GET', '/vessels');
}

export function createVessel(body: VesselIn): Promise<Vessel> {
  return request<Vessel>('POST', '/vessels', body);
}

export function deleteVessel(id: string): Promise<void> {
  return request<void>('DELETE', `/vessels/${encodeURIComponent(id)}`);
}

// ---------------------------------------------------------------- evaluate
export function evaluateRoutes(body: EvaluateRequest): Promise<EvaluateResponse> {
  return request<EvaluateResponse>('POST', '/routes/evaluate', body, { timeoutMs: ROUTE_TIMEOUT_MS });
}
