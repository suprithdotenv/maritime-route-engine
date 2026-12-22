import { useEffect, useState } from 'react';
import type { Vessel, VesselIn } from '../types';
import { type ApiError, createVessel, deleteVessel, listVessels, toApiError } from '../services/api';
import { loadJson, newLocalId, saveJson } from '../lib/localStore';

const STORE_KEY = 'voyageiq.localVessels.v1';

/**
 * Vessel profiles. Shared profiles come from GET /api/v1/vessels. On a public deployment (`write_access`
 * token/disabled) the visitor's own profiles are kept in this browser and sent inline to /routes/evaluate.
 */
export function useVessels(writeAccess: string | undefined) {
  const localMode = !!writeAccess && writeAccess !== 'open';
  const [shared, setShared] = useState<Vessel[]>([]);
  const [local, setLocal] = useState<Vessel[]>(() => loadJson<Vessel[]>(STORE_KEY, []));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    let alive = true;
    listVessels()
      .then((v) => alive && setShared(v))
      .catch((e) => alive && setError(toApiError(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  const vessels = localMode ? [...shared, ...local] : shared;
  const persist = (next: Vessel[]) => {
    setLocal(next);
    saveJson(STORE_KEY, next);
  };

  const create = async (body: VesselIn) => {
    if (!localMode) {
      const v = await createVessel(body);
      setShared((vs) => [...vs, v]);
      return v;
    }
    const now = new Date().toISOString();
    const v: Vessel = { ...body, id: newLocalId('local'), created_at: now, updated_at: now };
    persist([...local, v]);
    return v;
  };
  const remove = async (v: Vessel) => {
    if (v.id.startsWith('local-')) {
      persist(local.filter((x) => x.id !== v.id));
      return;
    }
    await deleteVessel(v.id);
    setShared((vs) => vs.filter((x) => x.id !== v.id));
  };
  /** The evaluate request fields identifying `id`: a saved id, or the inline profile of a local vessel. */
  const evaluateRef = (id: string): { vessel_id?: string; vessel?: VesselIn } => {
    const lv = local.find((x) => x.id === id);
    if (!lv) return { vessel_id: id };
    const { id: _id, created_at: _c, updated_at: _u, ...profile } = lv;
    void _id; void _c; void _u;
    return { vessel: profile };
  };
  const isEditable = (v: Vessel) => !localMode || v.id.startsWith('local-');
  return { vessels, loading, error, create, remove, evaluateRef, isEditable, localMode };
}
