import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { FUEL_TYPES, VESSEL_TYPES, type Vessel, type VesselIn } from '../../types';
import { type ApiError, toApiError } from '../../services/api';
import { ErrorAlert } from '../common/ErrorAlert';

const input = 'mt-1 h-9 w-full rounded-md border border-[#dadce0] bg-white px-2 text-sm text-gtext focus:border-gblue focus:outline-none';
const num = (v: string) => (v.trim() === '' ? null : Number(v));

/** Create a vessel profile (POST /api/v1/vessels). Values are user-entered; nothing is defaulted silently. */
export const VesselForm: React.FC<{ onCreate: (v: VesselIn) => Promise<Vessel>; onDone: (v: Vessel) => void; onCancel: () => void }> = ({ onCreate, onDone, onCancel }) => {
  const [f, setF] = useState({ name: '', vessel_type: 'container' as VesselIn['vessel_type'], imo: '', service: '14', refSpeed: '', refCons: '', fuel: 'VLSFO' });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      const v = await onCreate({
        name: f.name.trim(),
        vessel_type: f.vessel_type,
        imo_number: f.imo.trim() || null,
        service_speed_kn: Number(f.service),
        ref_speed_kn: num(f.refSpeed),
        ref_consumption_tpd: num(f.refCons),
        fuel_type: f.fuel,
        data_source: 'user-entered',
      });
      onDone(v);
    } catch (e) {
      setErr(toApiError(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-[#dadce0] p-3 text-xs text-gsub">
      <div className="text-sm font-medium text-gtext">New vessel profile</div>
      <label className="block">Name *<input className={input} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={200} /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block">Type
          <select className={input} value={f.vessel_type} onChange={(e) => setF({ ...f, vessel_type: e.target.value as VesselIn['vessel_type'] })}>
            {VESSEL_TYPES.map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}
          </select>
        </label>
        <label className="block">IMO (optional)<input className={input} value={f.imo} onChange={(e) => setF({ ...f, imo: e.target.value })} maxLength={7} inputMode="numeric" /></label>
        <label className="block">Service speed (kn) *<input className={input} type="number" min={0.1} max={40} step={0.5} value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} /></label>
        <label className="block">Fuel
          <select className={input} value={f.fuel} onChange={(e) => setF({ ...f, fuel: e.target.value })}>
            {FUEL_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        <label className="block">Ref. speed (kn)<input className={input} type="number" min={0.1} max={40} step={0.5} value={f.refSpeed} onChange={(e) => setF({ ...f, refSpeed: e.target.value })} /></label>
        <label className="block">Ref. consumption (t/day)<input className={input} type="number" min={0.1} max={500} step={1} value={f.refCons} onChange={(e) => setF({ ...f, refCons: e.target.value })} /></label>
      </div>
      <p className="text-[11px]">Fuel and CO₂ are only estimated when a reference speed and consumption are given (no default curve is invented).</p>
      <ErrorAlert error={err} onDismiss={() => setErr(null)} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="h-9 rounded-full px-4 text-sm font-medium text-gblue hover:bg-[#f1f3f4]">Cancel</button>
        <button type="button" onClick={save} disabled={!f.name.trim() || !(Number(f.service) > 0) || saving} className="flex h-9 items-center gap-1.5 rounded-full bg-gblue px-4 text-sm font-medium text-white hover:bg-gblue-dark disabled:opacity-40">
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save vessel
        </button>
      </div>
    </div>
  );
};
