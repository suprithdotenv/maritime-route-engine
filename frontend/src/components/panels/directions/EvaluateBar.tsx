import React, { useState } from 'react';
import { Loader2, Ship } from 'lucide-react';
import type { Vessel, VesselIn } from '../../../types';
import type { ApiError } from '../../../services/api';
import { ErrorAlert } from '../../common/ErrorAlert';
import { VesselForm } from '../VesselForm';

interface Props {
  vessels: Vessel[];
  vesselId: string;
  onVessel: (id: string) => void;
  departure: string; // datetime-local value
  onDeparture: (v: string) => void;
  speedKn: string;
  onSpeed: (v: string) => void;
  onCreateVessel: (v: VesselIn) => Promise<Vessel>;
  loading: boolean;
  error: ApiError | null;
  notice: string | null;
}

/** Vessel + departure selection; triggers POST /api/v1/routes/evaluate for all candidates. */
export const EvaluateBar: React.FC<Props> = (p) => {
  const [adding, setAdding] = useState(false);
  const sel = 'h-9 w-full rounded-md border border-[#dadce0] bg-white px-2 text-sm text-gtext focus:border-gblue focus:outline-none';
  return (
    <div className="space-y-2 border-b border-gray-200 px-4 py-3">
      <div className="flex items-center gap-2 text-sm font-medium text-gtext">
        <Ship className="h-4 w-4 text-gsub" /> Vessel & departure
        {p.loading && <Loader2 className="h-4 w-4 animate-spin text-gsub" />}
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <select
          className={sel}
          value={p.vesselId}
          onChange={(e) => (e.target.value === '__new' ? setAdding(true) : p.onVessel(e.target.value))}
          aria-label="Vessel"
        >
          <option value="">{p.vessels.length ? 'Choose a vessel for ETA / fuel / CO₂' : 'No vessels — add one'}</option>
          {p.vessels.map((v) => <option key={v.id} value={v.id}>{v.name} ({v.service_speed_kn} kn)</option>)}
          <option value="__new">+ New vessel…</option>
        </select>
        <input type="number" min={0.1} max={40} step={0.5} value={p.speedKn} onChange={(e) => p.onSpeed(e.target.value)} placeholder="kn" title="Planned speed (kn); empty = vessel service speed" className={`${sel} w-20`} />
      </div>
      <label className="flex items-center gap-2 text-xs text-gsub">
        Depart
        <input type="datetime-local" value={p.departure} onChange={(e) => p.onDeparture(e.target.value)} className={`${sel} flex-1`} />
      </label>
      {adding && <VesselForm onCreate={p.onCreateVessel} onDone={(v) => { setAdding(false); p.onVessel(v.id); }} onCancel={() => setAdding(false)} />}
      <ErrorAlert error={p.error} compact />
      {p.notice && <p className="text-[11px] text-gsub">{p.notice}</p>}
    </div>
  );
};
