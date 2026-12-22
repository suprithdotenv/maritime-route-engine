import { useCallback, useEffect, useMemo, useState } from 'react';
import type { InlineZone, ZoneCreate, ZoneOut } from '../types';
import { type ApiError, createZone, deleteZone, listZones, previewZone, toApiError, updateZone } from '../services/api';
import { loadJson, newLocalId, saveJson } from '../lib/localStore';

const STORE_KEY = 'voyageiq.localZones.v1';

interface LocalZone {
  out: ZoneOut;
  def: InlineZone;
}

const isEffective = (z: ZoneOut, now = Date.now()) =>
  z.active && (!z.valid_from || Date.parse(z.valid_from) <= now) && (!z.valid_to || Date.parse(z.valid_to) > now);

/**
 * Exclusion zones.
 *
 * - Shared zones live on the server (GET/POST/PATCH/DELETE /api/v1/constraints/exclusion-zones) and apply to
 *   every user's routes. On a public deployment (`write_access` token/disabled) visitors can see them but not
 *   change them.
 * - In that mode, zones a visitor draws are kept in this browser only and sent with each route request as
 *   `constraints.inline_zones`, so they never affect anyone else.
 */
export function useZones(writeAccess: string | undefined) {
  const localMode = !!writeAccess && writeAccess !== 'open';
  const [shared, setShared] = useState<ZoneOut[]>([]);
  const [local, setLocal] = useState<LocalZone[]>(() => loadJson<LocalZone[]>(STORE_KEY, []));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  // Re-evaluated every minute so local zones enter/leave their validity window without a reload.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setShared(await listZones(true));
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    listZones(true)
      .then((z) => alive && setShared(z))
      .catch((e) => alive && setError(toApiError(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  const persistLocal = (next: LocalZone[]) => {
    setLocal(next);
    saveJson(STORE_KEY, next);
  };

  const zones = useMemo(() => {
    if (!localMode) return shared;
    return [...shared, ...local.map((l) => ({ ...l.out, effective_now: isEffective(l.out, now) }))];
  }, [localMode, shared, local, now]);

  /** Zones sent inline with route requests, in the order the server numbers them (inline-1, inline-2, ...). */
  const inlineZones = useMemo(
    () => (localMode ? local.filter((l) => l.out.active).map((l) => l.def) : []),
    [localMode, local],
  );

  const zoneName = useCallback(
    (id: string) => {
      const m = /^inline-(\d+)$/.exec(id);
      if (m) return inlineZones[Number(m[1]) - 1]?.name ?? id;
      return zones.find((z) => z.id === id)?.name ?? id;
    },
    [inlineZones, zones],
  );

  const isEditable = useCallback((z: ZoneOut) => !localMode || z.id.startsWith('local-'), [localMode]);

  const create = async (body: ZoneCreate) => {
    if (!localMode) {
      const z = await createZone(body);
      setShared((zs) => [...zs, z]);
      return;
    }
    const def: InlineZone = {
      kind: body.kind, coordinates: body.coordinates, center: body.center, radius_km: body.radius_km,
      buffer_km: body.buffer_km, name: body.name, valid_from: body.valid_from ?? null, valid_to: body.valid_to ?? null,
    };
    const preview = await previewZone(def); // server-side validation + effective (buffered) geometry
    const now = new Date().toISOString();
    const out: ZoneOut = {
      id: newLocalId('local'), name: body.name, kind: body.kind, source_type: 'user', reason: body.reason ?? '',
      spec: preview.spec, geometry: preview.geometry, buffer_km: body.buffer_km ?? 0,
      valid_from: body.valid_from ?? null, valid_to: body.valid_to ?? null, active: body.active ?? true,
      effective_now: false, created_by: 'this browser', created_at: now, updated_at: now,
    };
    persistLocal([...local, { out, def }]);
  };

  const toggle = async (z: ZoneOut) => {
    if (z.id.startsWith('local-')) {
      persistLocal(local.map((l) => (l.out.id === z.id
        ? { ...l, out: { ...l.out, active: !l.out.active, updated_at: new Date().toISOString() } } : l)));
      return;
    }
    const u = await updateZone(z.id, { active: !z.active });
    setShared((zs) => zs.map((x) => (x.id === z.id ? u : x)));
  };

  const remove = async (z: ZoneOut) => {
    if (z.id.startsWith('local-')) {
      persistLocal(local.filter((l) => l.out.id !== z.id));
      return;
    }
    await deleteZone(z.id);
    setShared((zs) => zs.filter((x) => x.id !== z.id));
  };

  return { zones, loading, error, reload, create, toggle, remove, inlineZones, zoneName, isEditable, localMode };
}
