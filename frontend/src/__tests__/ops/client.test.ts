import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPlatformClient, PLATFORM_BASE } from '../../ops/api/client';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const denied = () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in', details: {}, requestId: 'r-1' } });
const auth = (accessToken: string) => ({ accessToken, expiresInSeconds: 900, user: { id: 'u' } });

/** A server that accepts one token at a time; each refresh issues the next. */
function server(opts: { refresh?: () => Response | Promise<Response> } = {}) {
  const state = { valid: 't0', refreshes: 0, calls: [] as { method: string; path: string; token: string | null }[] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace(PLATFORM_BASE, '');
    const token = ((init.headers ?? {}) as Record<string, string>).Authorization?.slice(7) ?? null;
    state.calls.push({ method: init.method ?? 'GET', path, token });
    await new Promise((r) => setTimeout(r, 1));
    if (path === '/auth/login') return json(200, auth(state.valid));
    if (path === '/auth/logout') return new Response(null, { status: 204 });
    if (path === '/auth/refresh') {
      state.refreshes++;
      if (opts.refresh) return opts.refresh();
      state.valid = `t${state.refreshes}`;
      return json(200, auth(state.valid));
    }
    return token === state.valid ? json(200, { path }) : denied();
  }));
  return state;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('platform client', () => {
  it('renews the token once for concurrent 401s and repeats every request', async () => {
    const s = server();
    const c = createPlatformClient();
    await c.signIn('/auth/login', {});
    s.valid = 'expired-on-server';
    const r = await Promise.all(['/a', '/b', '/c'].map((p) => c.request('GET', p)));
    expect(r).toEqual([{ path: '/a' }, { path: '/b' }, { path: '/c' }]);
    expect(s.refreshes).toBe(1);
  });

  it('does not refresh again when a late 401 was sent with an older token', async () => {
    const s = server();
    const c = createPlatformClient();
    await c.signIn('/auth/login', {});
    s.valid = 'expired-on-server';
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const res = await original(url, init);
      if (url.endsWith('/slow')) await new Promise((r) => setTimeout(r, 30));
      return res;
    });
    await Promise.all([c.request('GET', '/slow'), c.request('GET', '/fast')]);
    expect(s.refreshes).toBe(1);
  });

  it('restores the session from the cookie when there is no token yet', async () => {
    const s = server();
    const c = createPlatformClient();
    await expect(c.request('POST', '/voyages', {})).resolves.toEqual({ path: '/voyages' });
    expect(s.calls.map((x) => x.path)).toEqual(['/auth/refresh', '/voyages']);
  });

  it('ends the session once when the refresh is refused', async () => {
    const s = server({ refresh: denied });
    const c = createPlatformClient();
    const lost = vi.fn();
    c.setSessionLostHandler(lost);
    const r = await Promise.allSettled([c.request('GET', '/a'), c.request('GET', '/b')]);
    expect(r.map((x) => x.status)).toEqual(['rejected', 'rejected']);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(s.refreshes).toBe(1);
  });

  it('keeps the session when the server is only unreachable', async () => {
    const s = server({ refresh: () => new Response('bad gateway', { status: 502 }) });
    const c = createPlatformClient();
    await c.signIn('/auth/login', {});
    s.valid = 'expired-on-server';
    const lost = vi.fn();
    c.setSessionLostHandler(lost);
    await expect(c.request('GET', '/a')).rejects.toMatchObject({ status: 502 });
    expect(lost).not.toHaveBeenCalled();
  });

  it('returns a 401 that persists after a good refresh instead of looping', async () => {
    const s = server({ refresh: () => json(200, auth('never-accepted')) });
    const c = createPlatformClient();
    await expect(c.request('POST', '/me/password', {})).rejects.toMatchObject({ status: 401, requestId: 'r-1' });
    expect(s.refreshes).toBe(1);
  });

  it('does not bring a session back when sign-out overtakes a refresh', async () => {
    const s = server();
    const c = createPlatformClient();
    const pending = c.refresh().catch((e) => e);
    await c.signOut();
    expect(await pending).toMatchObject({ status: 401 });
    expect(s.calls.map((x) => x.path)).toEqual(['/auth/refresh', '/auth/logout']);
    await c.request('GET', '/a');
    expect(s.calls.filter((x) => x.path === '/a').map((x) => x.token)).toEqual(['t2']);
  });
});
