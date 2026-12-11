import React, { useState } from 'react';
import { Circle, Hexagon, Loader2, LocateFixed, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import type { ZoneCreate, ZoneDraft, ZoneOut } from '../types';
import { ApiError, toApiError } from '../services/api';
import { ErrorAlert } from './ErrorAlert';
import { fmtDateTime, localInputToIso } from '../lib/format';

interface Props {
  zones: ZoneOut[];
  zonesLoading: boolean;
  zonesError: ApiError | null;
  onReload: () => void;
  draft: ZoneDraft | null;
  onStartDraft: (kind: 'polygon' | 'circle') => void;
  onUndoVertex: () => void;
  onFinishPolygon: () => void;
  onCancelDraft: () => void;
  onRadiusChange: (km: number) => void;
  onCreate: (body: ZoneCreate) => Promise<void>;
  onToggleActive: (zone: ZoneOut) => Promise<void>;
  onDelete: (zone: ZoneOut) => Promise<void>;
  onFocus: (zone: ZoneOut) => void;
}

const input =
  'w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none';

/** Exclusion-zone drawing (polygon / circle), persistence form and saved-zone list. */
export const ZonePanel: React.FC<Props> = (p) => {
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [bufferKm, setBufferKm] = useState('0');
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [rowError, setRowError] = useState<{ id: string; error: ApiError } | null>(null);

  const d = p.draft;
  const ready =
    !!d && (d.kind === 'polygon' ? d.closed && d.vertices.length >= 3 : !!d.center && d.radiusKm > 0);

  const resetForm = () => {
    setName('');
    setReason('');
    setBufferKm('0');
    setValidFrom('');
    setValidTo('');
    setSaveError(null);
  };

  const save = async () => {
    if (!d || !ready) return;
    setSaving(true);
    setSaveError(null);
    const body: ZoneCreate = {
      kind: d.kind,
      name: name.trim(),
      reason: reason.trim(),
      buffer_km: Number(bufferKm) || 0,
      valid_from: localInputToIso(validFrom),
      valid_to: localInputToIso(validTo),
      active: true,
      source_type: 'user',
    };
    if (d.kind === 'polygon') body.coordinates = d.vertices;
    else {
      body.center = d.center;
      body.radius_km = d.radiusKm;
    }
    try {
      await p.onCreate(body);
      resetForm();
    } catch (e) {
      setSaveError(toApiError(e));
    } finally {
      setSaving(false);
    }
  };

  const rowAction = async (z: ZoneOut, fn: (z: ZoneOut) => Promise<void>) => {
    setBusy((b) => ({ ...b, [z.id]: true }));
    setRowError(null);
    try {
      await fn(z);
    } catch (e) {
      setRowError({ id: z.id, error: toApiError(e) });
    } finally {
      setBusy((b) => ({ ...b, [z.id]: false }));
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-[11px] leading-snug text-slate-400">
        Saved zones are hard constraints for every route request while active and inside their validity window.
        User-drawn zones are planning constraints, not official navigational warnings.
      </p>

      {/* Drawing tools */}
      {!d ? (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => p.onStartDraft('polygon')} className="flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700">
            <Hexagon className="h-3.5 w-3.5 text-rose-400" /> Draw polygon
          </button>
          <button type="button" onClick={() => p.onStartDraft('circle')} className="flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700">
            <Circle className="h-3.5 w-3.5 text-rose-400" /> Draw circle
          </button>
        </div>
      ) : (
        <div className="space-y-3 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
          <div className="flex items-center justify-between text-xs font-semibold text-rose-200">
            <span>New {d.kind} zone</span>
            <button type="button" onClick={() => { p.onCancelDraft(); resetForm(); }} className="text-[11px] font-normal text-slate-400 hover:text-white">
              Cancel
            </button>
          </div>

          {d.kind === 'polygon' ? (
            <div className="space-y-2">
              <p className="text-[11px] text-slate-300">
                {d.closed
                  ? `Polygon closed with ${d.vertices.length} vertices.`
                  : `Click the map to add vertices (${d.vertices.length} so far). Double-click or press Finish to close.`}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={p.onUndoVertex} disabled={d.vertices.length === 0} className="flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40">
                  <Undo2 className="h-3 w-3" /> Undo vertex
                </button>
                {!d.closed && (
                  <button type="button" onClick={p.onFinishPolygon} disabled={d.vertices.length < 3} className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-40">
                    Finish polygon
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-[11px] text-slate-300">
                {d.center ? `Centre ${d.center[1].toFixed(3)}°, ${d.center[0].toFixed(3)}° — click the map to move it.` : 'Click the map to place the centre.'}
              </p>
              <label className="block text-[11px] text-slate-400">
                Radius (km, geodesic, max 2000)
                <input type="number" min={1} max={2000} step={1} value={d.radiusKm || ''} onChange={(e) => p.onRadiusChange(Number(e.target.value))} className={`${input} mt-1`} />
              </label>
            </div>
          )}

          <div className="space-y-2">
            <label className="block text-[11px] text-slate-400">
              Name *
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="e.g. Naval exercise area" className={`${input} mt-1`} />
            </label>
            <label className="block text-[11px] text-slate-400">
              Reason
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} rows={2} placeholder="Why vessels must avoid this area" className={`${input} mt-1 resize-none`} />
            </label>
            <label className="block text-[11px] text-slate-400">
              Buffer (km, 0–500)
              <input type="number" min={0} max={500} step={1} value={bufferKm} onChange={(e) => setBufferKm(e.target.value)} className={`${input} mt-1`} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-[11px] text-slate-400">
                Valid from (optional)
                <input type="datetime-local" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} className={`${input} mt-1`} />
              </label>
              <label className="block text-[11px] text-slate-400">
                Valid to (optional)
                <input type="datetime-local" value={validTo} onChange={(e) => setValidTo(e.target.value)} className={`${input} mt-1`} />
              </label>
            </div>
          </div>

          <ErrorAlert error={saveError} onDismiss={() => setSaveError(null)} />

          <button
            type="button"
            onClick={save}
            disabled={!ready || !name.trim() || saving}
            className="flex w-full items-center justify-center gap-1.5 rounded-md bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save exclusion zone
          </button>
          {!ready && <p className="text-[10px] text-slate-500">Finish the geometry before saving.</p>}
        </div>
      )}

      {/* Saved zones */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Saved zones ({p.zones.length})</h3>
          <button type="button" onClick={p.onReload} className="text-slate-400 hover:text-white" title="Reload zones" aria-label="Reload zones">
            <RefreshCw className={`h-3.5 w-3.5 ${p.zonesLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <ErrorAlert error={p.zonesError} />
        {!p.zonesLoading && !p.zonesError && p.zones.length === 0 && (
          <div className="rounded-md border border-dashed border-slate-700 p-3 text-center text-[11px] text-slate-500">No exclusion zones saved.</div>
        )}
        <ul className="space-y-2">
          {p.zones.map((z) => (
            <li key={z.id} className={`rounded-md border p-2 text-xs ${z.active ? 'border-rose-900/70 bg-slate-950/70' : 'border-slate-800 bg-slate-950/40 opacity-70'}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium text-slate-100">{z.name}</div>
                  <div className="text-[10px] text-slate-400">
                    {z.kind}
                    {z.kind === 'circle' && typeof z.spec.radius_km === 'number' ? ` · r ${z.spec.radius_km} km` : ''}
                    {` · buffer ${z.buffer_km} km · ${z.source_type}`}
                  </div>
                </div>
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${z.effective_now ? 'bg-rose-900/70 text-rose-200' : 'bg-slate-800 text-slate-400'}`} title="effective_now: active and inside its validity window">
                  {z.effective_now ? 'In force' : z.active ? 'Outside window' : 'Inactive'}
                </span>
              </div>
              {z.reason && <p className="mt-1 text-[11px] text-slate-400">{z.reason}</p>}
              {(z.valid_from || z.valid_to) && (
                <p className="mt-1 text-[10px] text-slate-500">
                  Valid {fmtDateTime(z.valid_from)} → {fmtDateTime(z.valid_to)}
                </p>
              )}
              <div className="mt-2 flex items-center gap-3">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                  <input type="checkbox" checked={z.active} disabled={busy[z.id]} onChange={() => rowAction(z, p.onToggleActive)} className="accent-rose-500" />
                  Active
                </label>
                <button type="button" onClick={() => p.onFocus(z)} className="flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300">
                  <LocateFixed className="h-3 w-3" /> Show
                </button>
                <button
                  type="button"
                  disabled={busy[z.id]}
                  onClick={() => window.confirm(`Delete exclusion zone “${z.name}”?`) && rowAction(z, p.onDelete)}
                  className="ml-auto flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-400 disabled:opacity-40"
                >
                  {busy[z.id] ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />} Delete
                </button>
              </div>
              {rowError?.id === z.id && <div className="mt-2"><ErrorAlert error={rowError.error} compact onDismiss={() => setRowError(null)} /></div>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
