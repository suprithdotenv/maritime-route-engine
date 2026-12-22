import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, getCandidates, getHealth, listPorts } from '../services/api';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const ROUTE = { origin: { lon: 0, lat: 0 }, destination: { lon: 1, lat: 1 } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('API client', () => {
  it('parses the v1 error envelope', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(422, { error: { code: 'VALIDATION_ERROR', message: 'bad', details: { a: 1 }, request_id: 'r1' } })));
    const err = await getCandidates(ROUTE).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.requestId).toBe('r1');
  });

  it('retries reads on network errors and transient 503s', async () => {
    const f = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('upstream down', { status: 503 }))
      .mockResolvedValueOnce(json(200, { catalogue_version: 'v', provenance: 'p', ports: [] }));
    vi.stubGlobal('fetch', f);
    vi.useFakeTimers();
    const p = listPorts();
    await vi.runAllTimersAsync();
    await expect(p).resolves.toMatchObject({ ports: [] });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('does not retry route computations on generic failures', async () => {
    const f = vi.fn(async () => new Response('bad gateway', { status: 502 }));
    vi.stubGlobal('fetch', f);
    const err = await getCandidates(ROUTE).catch((e) => e);
    expect(err.code).toBe('HTTP_502');
    expect(err.message).toMatch(/temporarily unavailable/);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('retries a route request once when the engine is busy, honouring Retry-After', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json(503, { error: { code: 'ENGINE_BUSY', message: 'busy', details: { retry_after_s: 2 } } }, { 'Retry-After': '2' }))
      .mockResolvedValueOnce(json(200, { status: 'ok', candidates: [] }));
    vi.stubGlobal('fetch', f);
    vi.useFakeTimers();
    const p = getCandidates(ROUTE);
    await vi.advanceTimersByTimeAsync(1900);
    expect(f).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(p).resolves.toMatchObject({ status: 'ok' });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('times out hung requests with a TIMEOUT error', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')));
    })));
    vi.useFakeTimers();
    const p = listPorts(undefined, 50).catch((e) => e);
    await vi.advanceTimersByTimeAsync(21_000);
    const err = await p;
    expect(err.code).toBe('TIMEOUT');
  });

  it('caller aborts propagate as AbortError, not as API errors', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')));
    })));
    const ctrl = new AbortController();
    const p = listPorts(undefined, 50, ctrl.signal).catch((e) => e);
    ctrl.abort();
    const err = await p;
    expect(err).toBeInstanceOf(DOMException);
  });

  it('treats a 503 readiness body as not_ready, not as an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(503, { status: 'not_ready', checks: { water_index: false }, versions: {} })));
    const h = await getHealth();
    expect(h.httpStatus).toBe(503);
    expect(h.body.status).toBe('not_ready');
  });
});
