import { useEffect, useState } from 'react';
import type { Port } from '../types';
import { type ApiError, listPorts, toApiError } from '../services/api';

/** Debounced GET /api/v1/ports?q= while `enabled`. */
export function usePortSearch(query: string, enabled: boolean, limit = 8) {
  const [results, setResults] = useState<Port[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        setResults((await listPorts(query, limit, ctrl.signal)).ports);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setError(toApiError(e));
        setResults([]);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, enabled, limit]);
  return { results, loading, error };
}
