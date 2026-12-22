import { useEffect, useState } from 'react';
import { type Place, geocoderEnabled, searchPlaces } from '../services/geocode';

/** Debounced place search (only when the geocoder is enabled and the query has 3+ characters). */
export function usePlaceSearch(query: string, enabled: boolean) {
  const [places, setPlaces] = useState<Place[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || !geocoderEnabled || query.trim().length < 3) {
      setPlaces([]);
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        setPlaces(await searchPlaces(query, ctrl.signal));
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setError(e instanceof Error ? e.message : 'Place search failed');
        setPlaces([]);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 350);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, enabled]);
  return { places, loading, error };
}
