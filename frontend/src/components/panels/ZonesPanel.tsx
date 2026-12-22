import React, { useState } from 'react';
import { ArrowLeft, Circle, Hexagon, Loader2, LocateFixed, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import type { ZoneCreate, ZoneDraft, ZoneOut } from '../../types';
import { ApiError, toApiError } from '../../services/api';
import { ErrorAlert } from '../common/ErrorAlert';
import { fmtDateTime, localInputToIso } from '../../lib/format';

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
  onBack: () => void;
  /** Whether this visitor may toggle/delete the zone (shared zones are read-only on public deployments). */
  isEditable?: (zone: ZoneOut) => boolean;
  /** Public deployment: new zones are kept in this browser and sent with each request. */
  localMode?: boolean;
}

const input =
  'w-full rounded-md border border-[#dadce0] bg-white px-2 py-1.5 text-sm text-gtext placeholder:text-gsub focus:border-gblue focus:outline-none';

/** Exclusion-zone drawing (polygon / circle), persistence form and saved-zone list. */
export const ZonesPanel: React.FC<Props> = (p) => {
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
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-2">
        <button type="button" onClick={p.onBack} className="flex h-9 w-9 items-center justify-center rounded-full text-gsub hover:bg-[#f1f3f4]" aria-label="Back"><ArrowLeft className="h-5 w-5" /></button>
        <h2 className="text-lg text-gtext">Exclusion zones</h2>
      </div>
      <p className="text-xs leading-snug text-gsub">
        Saved zones are hard constraints for every route request while active and inside their validity window.
        User-drawn zones are planning constraints, not official navigational warnings.
      </p>

      {/* Drawing tools */}
      {!d ? (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => p.onStartDraft('polygon')} className="flex items-center justify-center gap-1.5 rounded-md border border-[#dadce0] bg-white px-3 py-2 text-sm font-medium text-gtext hover:bg-[#f1f3f4] rounded-full">
            <Hexagon className="h-3.5 w-3.5 text-[#d93025]" /> Draw polygon
          </button>
          <button type="button" onClick={() => p.onStartDraft('circle')} className="flex items-center justify-center gap-1.5 rounded-md border border-[#dadce0] bg-white px-3 py-2 text-sm font-medium text-gtext hover:bg-[#f1f3f4] rounded-full">
            <Circle className="h-3.5 w-3.5 text-[#d93025]" /> Draw circle
          </button>
        </div>
      ) : (
        <div className="space-y-3 rounded-lg border border-[#f6aea9] bg-[#fce8e6]/40 p-3">
          <div className="flex items-center justify-between text-sm font-medium text-gtext">
            <span>New {d.kind} zone</span>
            <button type="button" onClick={() => { p.onCancelDraft(); resetForm(); }} className="text-sm font-medium text-gblue hover:underline">
              Cancel
            </button>
          </div>

          {d.kind === 'polygon' ? (
            <div className="space-y-2">
              <p className="text-xs text-gtext">
                {d.closed
                  ? `Polygon closed with ${d.vertices.length} vertices.`
                  : `Click the map to add vertices (${d.vertices.length} so far). Double-click or press Finish to close.`}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={p.onUndoVertex} disabled={d.vertices.length === 0} className="flex items-center gap-1 rounded-full border border-[#dadce0] bg-white px-3 py-1 text-xs text-gtext hover:bg-[#f1f3f4] disabled:opacity-40">
                  <Undo2 className="h-3 w-3" /> Undo vertex
                </button>
                {!d.closed && (
                  <button type="button" onClick={p.onFinishPolygon} disabled={d.vertices.length < 3} className="rounded-full bg-gblue px-3 py-1 text-xs font-medium text-white hover:bg-gblue-dark disabled:opacity-40">
                    Finish polygon
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-gtext">
                {d.center ? `Centre ${d.center[1].toFixed(3)}°, ${d.center[0].toFixed(3)}° — click the map to move it.` : 'Click the map to place the centre.'}
              </p>
              <label className="block text-xs text-gsub">
                Radius (km, geodesic, max 2000)
                <input type="number" min={1} max={2000} step={1} value={d.radiusKm || ''} onChange={(e) => p.onRadiusChange(Number(e.target.value))} className={`${input} mt-1`} />
              </label>
            </div>
          )}

          <div className="space-y-2">
            <label className="block text-xs text-gsub">
              Name *
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="e.g. Naval exercise area" className={`${input} mt-1`} />
            </label>
            <label className="block text-xs text-gsub">
              Reason
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} rows={2} placeholder="Why vessels must avoid this area" className={`${input} mt-1 resize-none`} />
            </label>
            <label className="block text-xs text-gsub">
              Buffer (km, 0–500)
              <input type="number" min={0} max={500} step={1} value={bufferKm} onChange={(e) => setBufferKm(e.target.value)} className={`${input} mt-1`} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs text-gsub">
                Valid from (optional)
                <input type="datetime-local" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} className={`${input} mt-1`} />
              </label>
              <label className="block text-xs text-gsub">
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
            className="flex w-full items-center justify-center gap-1.5 rounded-full bg-gblue px-3 py-2 text-sm font-medium text-white hover:bg-gblue-dark disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save exclusion zone
          </button>
          {!ready && <p className="text-[11px] text-gsub">Finish the geometry before saving.</p>}
        </div>
      )}

      {/* Saved zones */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-gtext">{p.localMode ? 'Zones' : 'Saved zones'} ({p.zones.length})</h3>
          <button type="button" onClick={p.onReload} className="text-gsub hover:text-gtext" title="Reload zones" aria-label="Reload zones">
            <RefreshCw className={`h-3.5 w-3.5 ${p.zonesLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
        {p.localMode && (
          <p className="text-[11px] leading-snug text-gsub">
            Zones you draw are stored only in this browser and applied to your own route requests. Zones marked
            “shared” are published by the operators and apply to everyone.
          </p>
        )}
        <ErrorAlert error={p.zonesError} />
        {!p.zonesLoading && !p.zonesError && p.zones.length === 0 && (
          <div className="rounded-md border border-dashed border-[#dadce0] p-3 text-center text-sm text-gsub">No exclusion zones saved.</div>
        )}
        <ul className="space-y-2">
          {p.zones.map((z) => (
            <li key={z.id} className={`rounded-lg border p-3 text-xs ${z.active ? 'border-[#dadce0] bg-white' : 'border-[#e8eaed] bg-[#f8f9fa] opacity-75'}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-gtext">{z.name}</div>
                  <div className="text-[11px] text-gsub">
                    {z.kind}
                    {z.kind === 'circle' && typeof z.spec.radius_km === 'number' ? ` · r ${z.spec.radius_km} km` : ''}
                    {` · buffer ${z.buffer_km} km · ${p.localMode ? (z.id.startsWith('local-') ? 'this browser' : 'shared') : z.source_type}`}
                  </div>
                </div>
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${z.effective_now ? 'bg-[#fce8e6] text-[#c5221f]' : 'bg-[#f1f3f4] text-gsub'}`} title="effective_now: active and inside its validity window">
                  {z.effective_now ? 'In force' : z.active ? 'Outside window' : 'Inactive'}
                </span>
              </div>
              {z.reason && <p className="mt-1 text-xs text-gsub">{z.reason}</p>}
              {(z.valid_from || z.valid_to) && (
                <p className="mt-1 text-[11px] text-gsub">
                  Valid {fmtDateTime(z.valid_from)} → {fmtDateTime(z.valid_to)}
                </p>
              )}
              <div className="mt-2 flex items-center gap-3">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-gtext">
                  <input type="checkbox" checked={z.active} disabled={busy[z.id] || !(p.isEditable?.(z) ?? true)} onChange={() => rowAction(z, p.onToggleActive)} className="accent-[#1a73e8]" />
                  Active
                </label>
                <button type="button" onClick={() => p.onFocus(z)} className="flex items-center gap-1 text-xs text-gblue hover:underline">
                  <LocateFixed className="h-3 w-3" /> Show
                </button>
                {(p.isEditable?.(z) ?? true) && <button
                  type="button"
                  disabled={busy[z.id]}
                  onClick={() => window.confirm(`Delete exclusion zone “${z.name}”?`) && rowAction(z, p.onDelete)}
                  className="ml-auto flex items-center gap-1 text-xs text-gsub hover:text-[#d93025] disabled:opacity-40"
                >
                  {busy[z.id] ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />} Delete
                </button>}
              </div>
              {rowError?.id === z.id && <div className="mt-2"><ErrorAlert error={rowError.error} compact onDismiss={() => setRowError(null)} /></div>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
