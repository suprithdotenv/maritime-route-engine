import { useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { createVessel, deleteVessel, listVessels, updateVessel } from '../api/platform';
import type { FuelType, Vessel, VesselInput, VesselType } from '../api/types';
import { num, parseNum } from '../lib/format';
import { validImo } from '../lib/imo';
import { FUELS, VESSEL_LABEL } from '../lib/labels';
import { go, ops } from '../lib/opsRouter';
import { useLoad } from '../lib/useLoad';
import { Dialog, Empty, ErrorNote, Field, Loading, PageBody, PageHead } from '../ui/kit';

type NumKey = 'dwtT' | 'lengthM' | 'beamM' | 'designDraftM' | 'serviceSpeedKn' | 'refSpeedKn' | 'refConsumptionTpd' | 'maxWaveHeightM' | 'dailyOperatingCostUsd';
const GROUPS: { title: string; note?: string; fields: { key: NumKey; label: string; min?: number; max: number; required?: boolean; hint?: string }[] }[] = [
  {
    title: 'Dimensions',
    fields: [
      { key: 'dwtT', label: 'Deadweight, t', min: 1, max: 700_000 }, { key: 'lengthM', label: 'Length, m', min: 5, max: 500 },
      { key: 'beamM', label: 'Beam, m', min: 1, max: 100 }, { key: 'designDraftM', label: 'Design draft, m', min: 0.5, max: 35, hint: 'Not checked against canal or depth limits' },
    ],
  },
  {
    title: 'Speed and consumption', note: 'The reference point anchors the fuel estimate: daily consumption at one known speed.',
    fields: [
      { key: 'serviceSpeedKn', label: 'Service speed, kn', min: 1, max: 40, required: true }, { key: 'refSpeedKn', label: 'Reference speed, kn', min: 1, max: 40 },
      { key: 'refConsumptionTpd', label: 'Consumption at that speed, t per day', min: 0.1, max: 500 },
    ],
  },
  {
    title: 'Limits and cost',
    fields: [
      { key: 'maxWaveHeightM', label: 'Highest acceptable waves, m', min: 0.5, max: 20, hint: 'Routes above this are marked not feasible' },
      { key: 'dailyOperatingCostUsd', label: 'Operating cost, USD per day', max: 10_000_000 },
    ],
  },
];
const NUMERIC = GROUPS.flatMap((g) => g.fields);

function VesselForm({ vessel }: { vessel: Vessel | null }) {
  const [name, setName] = useState(vessel?.name ?? '');
  const [type, setType] = useState<VesselType>(vessel?.vesselType ?? 'container');
  const [fuel, setFuel] = useState<FuelType>(vessel?.fuelType ?? 'VLSFO');
  const [imo, setImo] = useState(vessel?.imoNumber ?? '');
  const [n, setN] = useState(() => Object.fromEntries(NUMERIC.map((f) => [f.key, vessel?.[f.key]?.toString() ?? ''])) as Record<NumKey, string>);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const numErr = (f: (typeof NUMERIC)[number]): string | null => {
    const v = parseNum(n[f.key]);
    if (v === null) {
      if (f.required) return 'Required';
      if (f.key === 'refSpeedKn' && n.refConsumptionTpd.trim()) return 'Needed with the consumption';
      if (f.key === 'refConsumptionTpd' && n.refSpeedKn.trim()) return 'Needed with the reference speed';
      return null;
    }
    return v >= (f.min ?? 0) && v <= f.max ? null : `Enter ${f.min ?? 0} to ${f.max.toLocaleString('en-GB')}`;
  };
  const errors = [name.trim() ? null : 'Enter a name', imo.trim() === '' || validImo(imo) ? null : 'Not a valid IMO number. Check the seven digits.'];
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    const form = e.currentTarget;
    if (errors.some(Boolean) || NUMERIC.some(numErr)) {
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true);
    setError(null);
    const numbers = Object.fromEntries(NUMERIC.map((f) => [f.key, parseNum(n[f.key])])) as Record<NumKey, number | null>;
    const body: VesselInput = { ...numbers, serviceSpeedKn: numbers.serviceSpeedKn!, name: name.trim(), vesselType: type, fuelType: fuel, imoNumber: imo.trim().replace(/^IMO\s*/i, '') || null };
    try {
      await (vessel ? updateVessel(vessel.id, body) : createVessel(body));
      go(ops('vessels'));
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate className="max-w-2xl space-y-7">
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Name" error={tried ? errors[0] : null}>{(p) => <input {...p} className="field" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="IMO number" error={tried ? errors[1] : null} hint="Optional">{(p) => <input {...p} className="field tabular" placeholder="9074729" value={imo} onChange={(e) => setImo(e.target.value)} />}</Field>
        <Field label="Type">{(p) => <select {...p} className="field" value={type} onChange={(e) => setType(e.target.value as VesselType)}>{Object.entries(VESSEL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}</Field>
        <Field label="Fuel">{(p) => <select {...p} className="field" value={fuel} onChange={(e) => setFuel(e.target.value as FuelType)}>{FUELS.map((f) => <option key={f}>{f}</option>)}</select>}</Field>
      </div>
      {GROUPS.map((g) => (
        <fieldset key={g.title}>
          <legend className="ops-h2">{g.title}</legend>
          {g.note && <p className="mt-1 text-muted">{g.note}</p>}
          <div className="mt-3 grid items-start gap-5 sm:grid-cols-2">
            {g.fields.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint ?? (f.required ? undefined : 'Optional')} error={tried ? numErr(f) : null}>
                {(p) => <input {...p} className="field tabular" inputMode="decimal" value={n[f.key]} onChange={(e) => setN({ ...n, [f.key]: e.target.value })} />}
              </Field>
            ))}
          </div>
        </fieldset>
      ))}
      {error && <ErrorNote title="The vessel was not saved" error={error} />}
      <div className="flex gap-2"><button type="submit" className="ops-btn ops-btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save vessel'}</button><a className="ops-btn" href={ops('vessels')}>Cancel</a></div>
    </form>
  );
}

function DeleteDialog({ vessel, onClose, onDone }: { vessel: Vessel; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteVessel(vessel.id);
      onDone();
    } catch (e) {
      setError(toApiError(e));
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Delete ${vessel.name}?`} onClose={onClose} busy={busy}>
      <p className="text-muted">A vessel that is used by a voyage cannot be deleted.</p>
      {error && <div className="mt-3"><ErrorNote title="The vessel was not deleted" error={error} /></div>}
      <div className="mt-5 flex justify-end gap-2"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Keep vessel</button><button type="button" className="ops-btn ops-btn-danger" disabled={busy} onClick={() => void run()}>{busy ? 'Deleting…' : 'Delete'}</button></div>
    </Dialog>
  );
}

export default function Vessels({ id }: { id?: string }) {
  const { data, error, reload } = useLoad((s) => listVessels(s), id ? 'form' : 'list');
  const [deleting, setDeleting] = useState<Vessel | null>(null);
  const editing = id && id !== 'new' ? data?.find((v) => v.id === id) : null;
  return (
    <PageBody width="max-w-6xl">
      <PageHead title={id === 'new' ? 'Add vessel' : id ? 'Edit vessel' : 'Vessels'}>{!id && <a className="ops-btn ops-btn-primary" href={ops('vessels', 'new')}>Add vessel</a>}</PageHead>
      {id === 'new' ? <VesselForm key="new" vessel={null} /> : error && !data ? <ErrorNote error={error} onRetry={() => void reload()} /> : !data ? <Loading label="Loading vessels" rows={5} />
        : id ? (editing ? <VesselForm key={id} vessel={editing} /> : <Empty title="Vessel not found"><a className="ops-link" href={ops('vessels')}>All vessels</a></Empty>)
          : data.length === 0 ? <Empty title="No vessels yet"><p>Add the ship you plan voyages for. Name and service speed are enough to start.</p></Empty> : (
            <div className="scrollbar-thin relative overflow-x-auto">
              <table className="ops-table">
                <thead><tr>{['Name', 'Type', 'Draft', 'Service speed', 'Consumption', 'Wave limit'].map((h, i) => <th key={h} scope="col" className={[2, 4, 5].includes(i) ? 'max-md:hidden' : ''}>{h}</th>)}<th><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {data.map((v) => (
                    <tr key={v.id}>
                      <td><a className="ops-link font-semibold" href={ops('vessels', v.id)}>{v.name}</a>{v.imoNumber && <span className="block text-muted">IMO {v.imoNumber}</span>}</td>
                      <td>{VESSEL_LABEL[v.vesselType] ?? v.vesselType}<span className="block text-muted">{v.fuelType}</span></td>
                      <td className="whitespace-nowrap max-md:hidden">{v.designDraftM ? num(v.designDraftM, 1, 'm') : <span className="text-muted">Not given</span>}</td><td className="whitespace-nowrap">{num(v.serviceSpeedKn, 1, 'kn')}</td>
                      <td className="max-md:hidden">{v.refConsumptionTpd ? <>{num(v.refConsumptionTpd, 1, 't per day')}<span className="block text-muted">at {num(v.refSpeedKn, 1, 'kn')}</span></> : <span className="text-muted">Not given</span>}</td>
                      <td className="max-md:hidden">{v.maxWaveHeightM ? num(v.maxWaveHeightM, 1, 'm') : <span className="text-muted">None</span>}</td>
                      <td className="text-right"><button type="button" className="ops-btn ops-btn-sm" aria-label={`Delete ${v.name}`} onClick={() => setDeleting(v)}>Delete</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      {deleting && <DeleteDialog vessel={deleting} onClose={() => setDeleting(null)} onDone={() => { setDeleting(null); void reload(); }} />}
    </PageBody>
  );
}
