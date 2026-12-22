import React, { useState } from 'react';
import { ArrowLeft, Loader2, Plus, Ship, Trash2 } from 'lucide-react';
import type { Vessel, VesselIn } from '../../types';
import { type ApiError, toApiError } from '../../services/api';
import { ErrorAlert } from '../common/ErrorAlert';
import { VesselForm } from './VesselForm';

interface Props {
  vessels: Vessel[];
  loading: boolean;
  error: ApiError | null;
  onCreate: (v: VesselIn) => Promise<Vessel>;
  onDelete: (v: Vessel) => Promise<void>;
  isEditable?: (v: Vessel) => boolean;
  localMode?: boolean;
  onBack: () => void;
}

/** Vessel profiles (GET/POST/DELETE /api/v1/vessels). */
export const VesselsPanel: React.FC<Props> = ({ vessels, loading, error, onCreate, onDelete, onBack, isEditable, localMode }) => {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowErr, setRowErr] = useState<ApiError | null>(null);
  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onBack} className="flex h-9 w-9 items-center justify-center rounded-full text-gsub hover:bg-[#f1f3f4]" aria-label="Back"><ArrowLeft className="h-5 w-5" /></button>
        <h2 className="text-lg text-gtext">Vessels</h2>
      </div>
      <p className="text-xs text-gsub">Vessel profiles drive ETA, fuel and CO₂ estimates.{localMode ? ' Profiles you add are stored only in this browser.' : ''}</p>
      <ErrorAlert error={error} />
      <ErrorAlert error={rowErr} onDismiss={() => setRowErr(null)} />
      {loading && <div className="skeleton h-14" />}
      {!loading && vessels.length === 0 && !adding && <p className="rounded-lg border border-dashed border-[#dadce0] p-4 text-center text-sm text-gsub">No vessels yet.</p>}
      <ul className="divide-y divide-gray-100">
        {vessels.map((v) => (
          <li key={v.id} className="flex items-center gap-3 py-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#e8f0fe]"><Ship className="h-4 w-4 text-gblue" /></span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm text-gtext">{v.name}</div>
              <div className="text-xs text-gsub">
                {v.vessel_type.replace('_', ' ')} · {v.service_speed_kn} kn · {v.fuel_type}
                {v.ref_consumption_tpd ? ` · ${v.ref_consumption_tpd} t/d @ ${v.ref_speed_kn} kn` : ' · no consumption ref.'}
              </div>
            </div>
            {(isEditable?.(v) ?? true) && <button
              type="button"
              disabled={busy === v.id}
              onClick={async () => {
                if (!window.confirm(`Delete vessel “${v.name}”?`)) return;
                setBusy(v.id);
                setRowErr(null);
                try { await onDelete(v); } catch (e) { setRowErr(toApiError(e)); } finally { setBusy(null); }
              }}
              className="flex h-8 w-8 items-center justify-center rounded-full text-gsub hover:bg-[#f1f3f4] hover:text-[#d93025]"
              aria-label="Delete vessel"
            >
              {busy === v.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            </button>}
          </li>
        ))}
      </ul>
      {adding ? (
        <VesselForm onCreate={onCreate} onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="flex h-9 items-center gap-2 rounded-full border border-[#dadce0] px-4 text-sm font-medium text-gblue hover:bg-[#f1f3f4]">
          <Plus className="h-4 w-4" /> Add vessel
        </button>
      )}
    </div>
  );
};
