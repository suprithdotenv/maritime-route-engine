import { useEffect, useState } from 'react';
import type { HealthState } from '../types';
import { getHealth, toApiError } from '../services/api';

/** Polls GET /api/v1/health: every 5 s until ready, then every 30 s. 503 => not_ready. */
export function useHealth(): HealthState {
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    const ctrl = new AbortController();
    const poll = async () => {
      let next: HealthState;
      try {
        const h = await getHealth(ctrl.signal);
        next = h.body.status === 'ready' && h.httpStatus === 200 ? { kind: 'ready', body: h.body } : { kind: 'not_ready', body: h.body };
      } catch (e) {
        if (!alive) return;
        const err = toApiError(e);
        next = { kind: 'unreachable', code: err.code, message: err.message };
      }
      if (!alive) return;
      setHealth(next);
      timer = setTimeout(poll, next.kind === 'ready' ? 30000 : 5000);
    };
    poll();
    return () => {
      alive = false;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, []);
  return health;
}
