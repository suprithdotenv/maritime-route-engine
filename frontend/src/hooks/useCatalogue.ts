import { useEffect, useState } from 'react';
import type { MetaResponse, Port } from '../types';
import { type ApiError, getMeta, listPorts, toApiError } from '../services/api';

export interface Catalogue {
  ports: Port[];
  version: string;
  provenance: string;
}

/** Loads the port catalogue (GET /api/v1/ports) and request limits + passages (GET /api/v1/meta) once. */
export function useCatalogue() {
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    listPorts(undefined, 500, ctrl.signal)
      .then((r) => setCatalogue({ ports: r.ports, version: r.catalogue_version, provenance: r.provenance }))
      .catch((e) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setError(toApiError(e));
      });
    getMeta().then(setMeta).catch((e) => setError(toApiError(e)));
    return () => ctrl.abort();
  }, []);
  return { catalogue, meta, error };
}
