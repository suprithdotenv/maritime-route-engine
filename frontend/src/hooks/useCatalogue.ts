import { useEffect, useState } from 'react';
import type { MetaResponse } from '../types';
import { type ApiError, type PortIndexEntry, getMeta, getPortIndex, listPorts, toApiError } from '../services/api';

export interface Catalogue {
  /** Every catalogue port in compact form (map display, filters). Full records come from GET /ports/{id}. */
  ports: PortIndexEntry[];
  version: string;
  provenance: string;
}

/** Loads the port index (GET /api/v1/ports/index), its provenance, and request limits + passages (GET /meta) once. */
export function useCatalogue() {
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    Promise.all([getPortIndex(ctrl.signal), listPorts(undefined, 1, ctrl.signal)])
      .then(([idx, head]) => setCatalogue({ ports: idx.ports, version: idx.version, provenance: head.provenance }))
      .catch((e) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setError(toApiError(e));
      });
    getMeta().then(setMeta).catch((e) => setError(toApiError(e)));
    return () => ctrl.abort();
  }, []);
  return { catalogue, meta, error };
}
