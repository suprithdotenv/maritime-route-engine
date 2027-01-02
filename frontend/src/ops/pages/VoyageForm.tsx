import { Suspense, lazy, useMemo, useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { useSession } from '../auth/session';
import { createVoyage, getVoyage, listVessels, updateVoyage } from '../api/platform';
import type { Place, Priorities, Vessel, Voyage } from '../api/types';
import { isoToUtcInput, num, parseNum, utcInputToIso } from '../lib/format';
import { DEFAULT_PRIORITIES } from '../lib/labels';
import { go, ops } from '../lib/opsRouter';
import { useLoad } from '../lib/useLoad';
import type { MapPoint } from '../map/OpsMap';
import { Empty, ErrorNote, Field, Loading, Notice, PageBody, PageHead } from '../ui/kit';
import { PlaceField } from '../ui/PlaceField';
import { PriorityFields } from '../ui/PriorityFields';

const OpsMap = lazy(() => import('../map/OpsMap'));

/** Tomorrow at the next full hour, as a starting point. */
const tomorrow = () => isoToUtcInput(new Date(Math.ceil((Date.now() + 86_400_000) / 3_600_000) * 3_600_000).toISOString());

function Form({ vessels, voyage }: { vessels: Vessel[]; voyage: Voyage | null }) {
  const { user } = useSession();
  const [name, setName] = useState(voyage?.name ?? '');
  const [vesselId, setVesselId] = useState(voyage?.vesselId ?? (vessels.length === 1 ? vessels[0].id : ''));
  const [origin, setOrigin] = useState<Place | null>(voyage?.origin ?? null);
  const [destination, setDestination] = useState<Place | null>(voyage?.destination ?? null);
  const [departure, setDeparture] = useState(voyage ? isoToUtcInput(voyage.departureTime) : tomorrow);
  const [speed, setSpeed] = useState(voyage?.speedKn?.toString() ?? '');
  const [load, setLoad] = useState(voyage?.loadFactor !== null && voyage?.loadFactor !== undefined ? String(Math.round(voyage.loadFactor * 100)) : '');
  const [price, setPrice] = useState(voyage?.fuelPriceUsdPerT?.toString() ?? '');
  const [priorities, setPriorities] = useState<Priorities>(voyage?.priorities ?? user.priorities ?? DEFAULT_PRIORITIES);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const vessel = vessels.find((v) => v.id === vesselId);
  const suggested = origin && destination ? `${origin.name} to ${destination.name}` : '';
  const iso = utcInputToIso(departure);
  const range = (s: string, lo: number, hi: number, text: string) => {
    const v = parseNum(s);
    return v === null || (v >= lo && v <= hi) ? null : text;
  };
  const errors = {
    name: name.trim() || suggested ? null : 'Enter a name',
    vessel: vessel ? null : 'Choose a vessel',
    origin: origin ? null : 'Choose a port or type coordinates',
    destination: !destination ? 'Choose a port or type coordinates' : origin && origin.lon === destination.lon && origin.lat === destination.lat ? 'Same place as the origin' : null,
    departure: iso ? null : 'Enter a date and time',
    speed: range(speed, 1, 40, 'Enter 1 to 40 kn'),
    load: range(load, 0, 100, 'Enter 0 to 100'),
    price: range(price, 1, 10_000, 'Enter a price from 1 to 10,000'),
    priorities: Object.values(priorities).some((v) => v > 0) ? null : 'x',
  };
  const show = (k: keyof typeof errors) => (tried ? errors[k] : null);
  const points = useMemo<MapPoint[]>(() => [
    ...(origin ? [{ key: 'o', lon: origin.lon, lat: origin.lat, className: 'viq-marker viq-marker-origin', text: 'A', title: origin.name }] : []),
    ...(destination ? [{ key: 'd', lon: destination.lon, lat: destination.lat, className: 'viq-marker viq-marker-dest', text: 'B', title: destination.name }] : []),
  ], [origin, destination]);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    const form = e.currentTarget;
    if (Object.values(errors).some(Boolean)) {
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true);
    setError(null);
    const pct = parseNum(load);
    const body = {
      name: name.trim() || suggested.slice(0, 120), vesselId, origin: origin!, destination: destination!, departureTime: iso!, priorities,
      speedKn: parseNum(speed), loadFactor: pct === null ? null : pct / 100, fuelPriceUsdPerT: parseNum(price),
    };
    try {
      const saved = voyage ? await updateVoyage(voyage.id, body) : await createVoyage(body);
      go(ops('voyages', saved?.id ?? voyage!.id, 'plan'));
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,30rem)_minmax(0,1fr)]">
      <form onSubmit={submit} noValidate className="space-y-5">
        {voyage && voyage.status !== 'DRAFT' && <Notice tone="warn">Changing anything but the name returns the voyage to draft and clears a selected route. You will then need to run the plan again.</Notice>}
        <Field label="Vessel" error={show('vessel')} hint={vessel ? `Service speed ${num(vessel.serviceSpeedKn, 1, 'kn')}${vessel.refConsumptionTpd ? '' : '. No reference consumption, so fuel estimates are less certain'}` : undefined}>
          {(p) => (
            <select {...p} className="field" value={vesselId} onChange={(e) => setVesselId(e.target.value)}>
              <option value="">Choose a vessel</option>{vessels.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          )}
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <PlaceField label="Origin" value={origin} onChange={setOrigin} error={show('origin')} />
          <PlaceField label="Destination" value={destination} onChange={setDestination} error={show('destination')} />
        </div>
        <Field label="Voyage name" error={show('name')} hint="Left empty, the two places are used">{(p) => <input {...p} className="field" maxLength={120} placeholder={suggested} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Departure (UTC)" error={show('departure')} hint={iso && Date.parse(iso) < Date.now() ? 'This time has passed' : undefined}>{(p) => <input {...p} type="datetime-local" className="field tabular" value={departure} onChange={(e) => setDeparture(e.target.value)} />}</Field>
          <Field label="Speed, kn" error={show('speed')} hint="Empty uses the service speed">{(p) => <input {...p} className="field tabular" inputMode="decimal" placeholder={vessel ? String(vessel.serviceSpeedKn) : ''} value={speed} onChange={(e) => setSpeed(e.target.value)} />}</Field>
          <Field label="Load, % of capacity" error={show('load')} hint="Optional">{(p) => <input {...p} className="field tabular" inputMode="decimal" value={load} onChange={(e) => setLoad(e.target.value)} />}</Field>
          <Field label="Fuel price, USD per t" error={show('price')} hint="Optional, needed for fuel cost">{(p) => <input {...p} className="field tabular" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />}</Field>
        </div>
        <div>
          <h2 className="ops-h2">Priorities</h2>
          <p className="mb-3 mt-1 text-muted">These set how routes are ranked. Hard limits such as draft and wave height always apply.</p>
          <PriorityFields value={priorities} onChange={setPriorities} />
        </div>
        {error && <ErrorNote title="The voyage was not saved" error={error} />}
        <div className="flex gap-2">
          <button type="submit" className="ops-btn ops-btn-primary" disabled={busy}>{busy ? 'Saving…' : voyage ? 'Save changes' : 'Create voyage'}</button>
          <a className="ops-btn" href={voyage ? ops('voyages', voyage.id) : ops('voyages')}>Cancel</a>
        </div>
      </form>
      <div className="relative hidden min-h-96 overflow-hidden rounded-lg border border-line bg-deep lg:sticky lg:top-0 lg:block lg:h-[calc(100dvh-11rem)]">
        <Suspense fallback={null}><OpsMap label="Map of origin and destination" embedded points={points} fitKey={points.map((p) => `${p.key}${p.lon},${p.lat}`).join()} /></Suspense>
      </div>
    </div>
  );
}

export default function VoyageForm({ voyageId }: { voyageId?: string }) {
  const { data, error, reload } = useLoad(async (s) => {
    const [vessels, voyage] = await Promise.all([listVessels(s), voyageId ? getVoyage(voyageId, s) : null]);
    return { vessels, voyage };
  }, voyageId ?? 'new');
  const locked = data?.voyage && !['DRAFT', 'PLANNED', 'ROUTE_SELECTED'].includes(data.voyage.status);
  return (
    <PageBody width="max-w-[84rem]">
      <PageHead title={voyageId ? 'Edit voyage' : 'New voyage'} />
      {error ? <ErrorNote error={error} onRetry={() => void reload()} /> : !data ? <Loading label="Loading" rows={6} />
        : locked ? <Empty title="This voyage can no longer be edited"><a className="ops-link" href={ops('voyages', voyageId!)}>Back to the voyage</a></Empty>
          : data.vessels.length === 0 ? <Empty title="Add a vessel first"><p>Routes, risk and fuel depend on the vessel.</p><a className="ops-btn ops-btn-primary" href={ops('vessels', 'new')}>Add vessel</a></Empty>
            : <Form vessels={data.vessels} voyage={data.voyage} />}
    </PageBody>
  );
}
