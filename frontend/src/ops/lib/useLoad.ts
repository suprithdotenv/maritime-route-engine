import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';

export interface Loaded<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => Promise<void>;
  setData: (d: T) => void;
}

/** Load on mount and when `key` changes; optionally again every `pollMs` while the tab is visible. Old data stays while reloading. */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, key: string, pollMs?: number): Loaded<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: ApiError | null; loading: boolean }>({ key, data: null, error: null, loading: true });
  const fn = useRef(load);
  useEffect(() => {
    fn.current = load;
  });
  const ctrl = useRef<AbortController | null>(null);

  const run = useCallback(async () => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setState((s) => (s.key === key ? { ...s, loading: true } : { key, data: null, error: null, loading: true }));
    try {
      const data = await fn.current(c.signal);
      if (!c.signal.aborted) setState({ key, data, error: null, loading: false });
    } catch (e) {
      if (!c.signal.aborted) setState((s) => ({ ...s, error: toApiError(e), loading: false }));
    }
  }, [key]);

  useEffect(() => {
    void run();
    const t = pollMs ? setInterval(() => { if (!document.hidden) void run(); }, pollMs) : undefined;
    return () => {
      clearInterval(t);
      ctrl.current?.abort();
    };
  }, [run, pollMs]);

  const setData = useCallback((data: T) => {
    ctrl.current?.abort(); // a reload under way would overwrite this with older data
    setState({ key, data, error: null, loading: false });
  }, [key]);
  const fresh = state.key === key;
  return { data: fresh ? state.data : null, error: fresh ? state.error : null, loading: fresh ? state.loading : true, reload: run, setData };
}
