// Typed client for the VoyageIQ API v1 (FastAPI, prefix /api/v1).
// All failures are surfaced as ApiError, parsed from the {"error": {code, message, details}} envelope.
import type {
  CandidateSetResponse,
  CandidatesRequest,
  ErrorResponse,
  PortListResponse,
  ReadinessResponse,
  RerouteRequest,
  ValidateRequest,
  ValidationResponse,
  ZoneCreate,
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

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${V1}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', 'The VoyageIQ API could not be reached. Is the backend running?');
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
    const rid = res.headers.get('X-Request-ID') ?? undefined;
    if (isEnvelope(parsed)) {
      const { code, message, details, request_id } = parsed.error;
      throw new ApiError(res.status, code, message, details ?? {}, request_id ?? rid);
    }
    throw new ApiError(res.status, `HTTP_${res.status}`,
      `Unexpected response from the API (HTTP ${res.status}); it did not use the v1 error envelope.`, {}, rid);
  }
  if (parsed === undefined) {
    throw new ApiError(res.status, 'BAD_RESPONSE', 'The API returned a response that is not valid JSON.');
  }
  return parsed as T;
}

// ------------------------------------------------------------------ health
export interface HealthResult {
  httpStatus: number;
  body: ReadinessResponse;
}

/** GET /api/v1/health. A 503 carries a ReadinessResponse body (status "not_ready"), not an error. */
export async function getHealth(signal?: AbortSignal): Promise<HealthResult> {
  let res: Response;
  try {
    res = await fetch(`${V1}/health`, { signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK_ERROR', 'The VoyageIQ API could not be reached. Is the backend running?');
  }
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
    `Health endpoint returned an unexpected payload (HTTP ${res.status}). Is the dev proxy pointing at the VoyageIQ backend?`);
}

// ------------------------------------------------------------------- ports
export function listPorts(q?: string, limit = 50, signal?: AbortSignal): Promise<PortListResponse> {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set('q', q.trim());
  params.set('limit', String(limit));
  return request<PortListResponse>('GET', `/ports?${params.toString()}`, undefined, signal);
}

// ------------------------------------------------------------------ routes
export function getCandidates(body: CandidatesRequest): Promise<CandidateSetResponse> {
  return request<CandidateSetResponse>('POST', '/routes/candidates', body);
}

export function validateRoute(body: ValidateRequest): Promise<ValidationResponse> {
  return request<ValidationResponse>('POST', '/routes/validate', body);
}

export function reroute(body: RerouteRequest): Promise<CandidateSetResponse> {
  return request<CandidateSetResponse>('POST', '/routes/reroute', body);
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

export function deleteZone(id: string): Promise<void> {
  return request<void>('DELETE', `/constraints/exclusion-zones/${encodeURIComponent(id)}`);
}
