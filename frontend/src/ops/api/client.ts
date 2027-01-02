// Transport for the platform API: bearer token in memory, silent refresh, shared error envelope.
import { ApiError, fetchWithTimeout, parseError, retryAfterMs, sleep } from '../../services/api';
import type { AuthResponse } from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
export const PLATFORM_BASE = `${API_BASE}/api/platform/v1`;

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** The refresh cookie rotates on use and reuse revokes it, so tabs must take turns. */
function acrossTabs<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? (locks.request('viq-refresh', fn) as Promise<T>) : fn();
}

export function createPlatformClient() {
  let token: string | null = null;
  let refreshing: Promise<AuthResponse> | null = null;
  // Bumped on sign-in and sign-out, so a refresh that was under way cannot bring an old session back.
  let generation = 0;
  let onSessionLost: () => void = () => {};

  async function send<T>(method: string, path: string, body: unknown, bearer: string | null, opts: CallOptions): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const res = await fetchWithTimeout(`${PLATFORM_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: API_BASE ? 'include' : 'same-origin',
    }, opts.timeoutMs ?? 20_000, opts.signal);
    const text = res.status === 204 ? '' : await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (!res.ok) {
      const err = await parseError(res, parsed);
      const wait = retryAfterMs(res, err.details);
      throw wait === null ? err : new ApiError(err.status, err.code, err.message, { ...err.details, retry_after_s: wait / 1000 }, err.requestId);
    }
    if (text && parsed === undefined) throw new ApiError(res.status, 'BAD_RESPONSE', 'The server returned a response that is not valid JSON.');
    return parsed as T;
  }

  /** One refresh at a time; everyone who needs a new token waits for the same one. */
  function refresh(): Promise<AuthResponse> {
    if (!refreshing) {
      const started = generation;
      refreshing = acrossTabs(() => send<AuthResponse>('POST', '/auth/refresh', undefined, null, {}))
        .then((auth) => {
          if (started !== generation) throw new ApiError(401, 'UNAUTHENTICATED', 'The session has ended.');
          token = auth.accessToken;
          return auth;
        })
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function request<T>(method: string, path: string, body?: unknown, opts: CallOptions = {}): Promise<T> {
    const attempt = async (): Promise<T> => {
      for (let n = 0; ; n++) {
        try {
          return await send<T>(method, path, body, token, opts);
        } catch (e) {
          const transient = e instanceof ApiError && (e.code === 'NETWORK_ERROR' || [502, 503, 504].includes(e.status));
          if (method !== 'GET' || !transient || n >= 2) throw e;
          await sleep(500 * 3 ** n, opts.signal);
        }
      }
    };
    const used = token;
    try {
      if (used === null) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in.');
      return await attempt();
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
      // Another call may already have renewed the token while this one was on its way.
      if (token === used) {
        const started = generation;
        try {
          await refresh();
        } catch (r) {
          // Only a refusal ends the session. An unreachable server does not sign anyone out.
          if (r instanceof ApiError && (r.status === 401 || r.status === 403) && started === generation) {
            token = null;
            generation++;
            onSessionLost();
          }
          throw r;
        }
      }
      return attempt();
    }
  }

  async function signIn(path: '/auth/login' | '/auth/register', body: unknown): Promise<AuthResponse> {
    const auth = await send<AuthResponse>('POST', path, body, null, {});
    generation++;
    token = auth.accessToken;
    return auth;
  }

  async function signOut(): Promise<void> {
    generation++;
    token = null;
    // A refresh under way would set a new cookie after the old one is revoked: let it finish first.
    await refreshing?.catch(() => undefined);
    await acrossTabs(() => send<void>('POST', '/auth/logout', undefined, null, {}));
  }

  return {
    request, refresh, signIn, signOut,
    setSessionLostHandler: (fn: () => void) => { onSessionLost = fn; },
  };
}

export const client = createPlatformClient();
