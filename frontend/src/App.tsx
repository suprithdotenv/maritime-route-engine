import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpDown, Loader2, Route as RouteIcon, Ship } from 'lucide-react';
import { Navbar } from './components/Navbar';
import { MapComponent, type FocusRequest } from './components/MapComponent';
import { PortPicker } from './components/PortPicker';
import { WaypointPanel } from './components/WaypointPanel';
import { ZonePanel } from './components/ZonePanel';
import { CandidatePanel } from './components/CandidatePanel';
import { ReroutePanel } from './components/ReroutePanel';
import { ErrorAlert } from './components/ErrorAlert';
import type {
  Candidate, CandidateSetResponse, ConstraintSelection, Endpoint, HealthState, LonLat, MapMode, Position,
  ZoneCreate, ZoneDraft, ZoneOut,
} from './types';
import {
  ApiError, createZone, deleteZone, getCandidates, getHealth, listPorts, listZones, reroute, toApiError,
  updateZone, validateRoute,
} from './services/api';
import { pointAlongRoute } from './lib/geo';

type Tab = 'voyage' | 'waypoints' | 'zones';

interface ResultState {
  res: CandidateSetResponse;
  kind: 'candidates' | 'reroute';
  previous: { label: string; coordinates: Position[] } | null;
  fingerprint: string;
}

// Every route request applies the persisted exclusion zones in force at request time.
const CONSTRAINTS: ConstraintSelection = { use_saved_zones: true };

const NOT_FOR_NAVIGATION =
  'Decision support only — not for navigation. Routes use OpenStreetMap coastline data without depths, traffic separation schemes or navigational warnings.';

export function App() {
  // ---------------------------------------------------------------- health
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    const ctrl = new AbortController();
    const poll = async () => {
      let next: HealthState;
      try {
        const h = await getHealth(ctrl.signal);
        next = h.body.status === 'ready' && h.httpStatus === 200 ? { kind: 'ready', body: h.body } : { kind: 'not_ready', body: h.body };
      } catch (e) {
        if (!alive) return;
        const err = toApiError(e);
        next = { kind: 'unreachable', code: err.code, message: err.message };
      }
      if (!alive) return;
      setHealth(next);
      timer = setTimeout(poll, next.kind === 'ready' ? 30000 : 5000);
    };
    poll();
    return () => {
      alive = false;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, []);
  const engineReady = health.kind === 'ready';

  // ------------------------------------------------- port catalogue + inputs
  const [catalogue, setCatalogue] = useState<{ version: string; provenance: string } | null>(null);
  const [catalogueError, setCatalogueError] = useState<ApiError | null>(null);
  const [origin, setOrigin] = useState<Endpoint | null>(null);
  const [destination, setDestination] = useState<Endpoint | null>(null);
  const [waypoints, setWaypoints] = useState<LonLat[]>([]);
  const [maxAlternatives, setMaxAlternatives] = useState(3);
  const [refinementLevel, setRefinementLevel] = useState(1);

  useEffect(() => {
    const ctrl = new AbortController();
    listPorts(undefined, 500, ctrl.signal)
      .then((res) => {
        setCatalogue({ version: res.catalogue_version, provenance: res.provenance });
        // Sensible defaults from the live catalogue (Mumbai → Alexandria via Suez when available).
        const byId = (id: string) => res.ports.find((p) => p.id === id);
        const o = byId('mumbai-jnpt') ?? res.ports[0];
        const d = byId('alexandria-harbor') ?? res.ports[1];
        if (o) setOrigin((cur) => cur ?? { lon: o.lon, lat: o.lat, label: o.name, portId: o.id });
        if (d) setDestination((cur) => cur ?? { lon: d.lon, lat: d.lat, label: d.name, portId: d.id });
      })
      .catch((e) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setCatalogueError(toApiError(e));
      });
    return () => ctrl.abort();
  }, []);

  // ------------------------------------------------------------------ zones
  const [zones, setZones] = useState<ZoneOut[]>([]);
  const [zonesLoading, setZonesLoading] = useState(false);
  const [zonesError, setZonesError] = useState<ApiError | null>(null);
  const [draft, setDraft] = useState<ZoneDraft | null>(null);

  const reloadZones = useCallback(async () => {
    setZonesLoading(true);
    setZonesError(null);
    try {
      setZones(await listZones(true));
    } catch (e) {
      setZonesError(toApiError(e));
    } finally {
      setZonesLoading(false);
    }
  }, []);
  useEffect(() => {
    reloadZones();
  }, [reloadZones]);

  // ------------------------------------------------------------- map modes
  const [mode, setMode] = useState<MapMode>('none');
  const [tab, setTab] = useState<Tab>('voyage');
  const toggleMode = (m: MapMode) => setMode((cur) => (cur === m ? 'none' : m));
  const [fitKey, setFitKey] = useState(0);
  const [focus, setFocus] = useState<FocusRequest | null>(null);

  // ----------------------------------------------------------------- routes
  const [result, setResult] = useState<ResultState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState<ApiError | null>(null);
  const [position, setPosition] = useState<LonLat | null>(null);
  const [speedKn, setSpeedKn] = useState('');
  const [rerouteLoading, setRerouteLoading] = useState(false);
  const [rerouteError, setRerouteError] = useState<ApiError | null>(null);

  const fingerprint = useMemo(
    () =>
      JSON.stringify({
        o: origin && [origin.lon, origin.lat],
        d: destination && [destination.lon, destination.lat],
        w: waypoints.map((w) => [w.lon, w.lat]),
        z: zones.map((z) => [z.id, z.active, z.effective_now, z.updated_at]),
      }),
    [origin, destination, waypoints, zones],
  );
  const stale = !!result && result.fingerprint !== fingerprint;
  const selected: Candidate | null = result?.res.candidates.find((c) => c.id === selectedId) ?? null;

  const computeCandidates = async () => {
    if (!origin || !destination) return;
    setMode('none');
    setRouteLoading(true);
    setRouteError(null);
    try {
      const res = await getCandidates({
        origin: { lon: origin.lon, lat: origin.lat },
        destination: { lon: destination.lon, lat: destination.lat },
        waypoints,
        constraints: CONSTRAINTS,
        refinement_level: refinementLevel,
        max_alternatives: maxAlternatives,
      });
      setResult({ res, kind: 'candidates', previous: null, fingerprint });
      setSelectedId(res.candidates[0]?.id ?? null);
      setPosition(null);
      setRerouteError(null);
      setFitKey((k) => k + 1);
    } catch (e) {
      setRouteError(toApiError(e));
    } finally {
      setRouteLoading(false);
    }
  };

  const doReroute = async () => {
    if (!result || !selected || !position || !destination) return;
    setMode('none');
    setRerouteLoading(true);
    setRerouteError(null);
    try {
      const speed = Number(speedKn);
      const res = await reroute({
        current_position: position,
        destination: { lon: destination.lon, lat: destination.lat },
        waypoints,
        previous_route_set_id: result.res.route_set_id,
        previous_candidate_id: selected.id,
        constraints: CONSTRAINTS,
        speed_kn: speedKn !== '' && speed > 0 ? speed : null,
        refinement_level: refinementLevel,
        max_alternatives: maxAlternatives,
      });
      setResult({ res, kind: 'reroute', previous: { label: selected.label, coordinates: selected.coordinates }, fingerprint });
      setSelectedId(res.candidates[0]?.id ?? null);
      setFitKey((k) => k + 1);
    } catch (e) {
      setRerouteError(toApiError(e));
    } finally {
      setRerouteLoading(false);
    }
  };

  const clearResult = () => {
    setResult(null);
    setSelectedId(null);
    setRouteError(null);
    setPosition(null);
    setRerouteError(null);
  };

  // ------------------------------------------------------------- map clicks
  const handleMapClick = (c: LonLat) => {
    switch (mode) {
      case 'origin':
        setOrigin({ ...c, label: 'Custom point' });
        setMode('none');
        break;
      case 'destination':
        setDestination({ ...c, label: 'Custom point' });
        setMode('none');
        break;
      case 'waypoint':
        setWaypoints((w) => [...w, c]);
        break;
      case 'zone-polygon':
        setDraft((d) => {
          if (!d || d.kind !== 'polygon' || d.closed) return d;
          const last = d.vertices[d.vertices.length - 1];
          if (last && last[0] === c.lon && last[1] === c.lat) return d; // double-click emits duplicate clicks
          return { ...d, vertices: [...d.vertices, [c.lon, c.lat]] };
        });
        break;
      case 'zone-circle':
        setDraft((d) => (d && d.kind === 'circle' ? { ...d, center: [c.lon, c.lat] } : d));
        break;
      case 'position':
        setPosition(c);
        setMode('none');
        break;
      default:
        break;
    }
  };

  const finishPolygon = () => {
    setDraft((d) => (d && d.kind === 'polygon' && d.vertices.length >= 3 ? { ...d, closed: true } : d));
    setMode((m) => (m === 'zone-polygon' ? 'none' : m));
  };

  const startDraft = (kind: 'polygon' | 'circle') => {
    setDraft(kind === 'polygon' ? { kind, vertices: [], closed: false } : { kind, center: null, radiusKm: 50 });
    setMode(kind === 'polygon' ? 'zone-polygon' : 'zone-circle');
  };

  const cancelDraft = () => {
    setDraft(null);
    setMode((m) => (m === 'zone-polygon' || m === 'zone-circle' ? 'none' : m));
  };

  const onCreateZone = async (body: ZoneCreate) => {
    const z = await createZone(body); // errors propagate to the ZonePanel form
    setZones((zs) => [...zs, z]);
    cancelDraft();
  };

  const onToggleZone = async (z: ZoneOut) => {
    const updated = await updateZone(z.id, { active: !z.active });
    setZones((zs) => zs.map((x) => (x.id === z.id ? updated : x)));
  };

  const onDeleteZone = async (z: ZoneOut) => {
    await deleteZone(z.id);
    setZones((zs) => zs.filter((x) => x.id !== z.id));
  };

  const switchTab = (t: Tab) => {
    setTab(t);
    // Leaving a tab cancels its map-click mode so clicks never do something invisible.
    if (t !== 'voyage' && (mode === 'origin' || mode === 'destination')) setMode('none');
    if (t !== 'waypoints' && mode === 'waypoint') setMode('none');
    if (t !== 'zones' && draft) cancelDraft();
  };

  const swap = () => {
    setOrigin(destination);
    setDestination(origin);
  };

  const canCompute = engineReady && !!origin && !!destination && !routeLoading;
  const healthBlocker =
    health.kind === 'loading' ? 'Checking routing engine readiness…'
      : health.kind === 'not_ready' ? 'Routing engine is loading or not ready (HTTP 503 from /api/v1/health). Routing is disabled until it is ready.'
        : health.kind === 'unreachable' ? `API unreachable: ${health.message}` : null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 font-sans">
      <Navbar health={health} />
      <div role="note" className="z-20 flex shrink-0 items-center gap-2 border-b border-amber-900/60 bg-amber-950/70 px-4 py-1.5 text-[11px] text-amber-100">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span>{NOT_FOR_NAVIGATION}</span>
      </div>

      <div className="relative flex flex-1 overflow-hidden">
        {/* ----------------------------------------------------------- left */}
        <aside className="z-10 flex w-[22rem] shrink-0 flex-col border-r border-slate-800 bg-slate-900">
          <nav className="flex shrink-0 border-b border-slate-800 text-xs">
            {([
              ['voyage', 'Voyage'],
              ['waypoints', `Waypoints${waypoints.length ? ` (${waypoints.length})` : ''}`],
              ['zones', `Zones${zones.length ? ` (${zones.filter((z) => z.effective_now).length}/${zones.length})` : ''}`],
            ] as [Tab, string][]).map(([t, label]) => (
              <button
                key={t}
                type="button"
                onClick={() => switchTab(t)}
                className={`flex-1 border-b-2 px-2 py-2.5 font-medium ${tab === t ? 'border-cyan-500 text-cyan-300' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {tab === 'voyage' && (
              <>
                <ErrorAlert error={catalogueError} />
                <PortPicker label="Origin" accent="emerald" value={origin} onChange={setOrigin} picking={mode === 'origin'} onTogglePick={() => toggleMode('origin')} />
                <div className="flex justify-center">
                  <button type="button" onClick={swap} className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200">
                    <ArrowUpDown className="h-3 w-3" /> Swap
                  </button>
                </div>
                <PortPicker label="Destination" accent="rose" value={destination} onChange={setDestination} picking={mode === 'destination'} onTogglePick={() => toggleMode('destination')} />

                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-[11px] text-slate-400">
                    Alternatives
                    <select value={maxAlternatives} onChange={(e) => setMaxAlternatives(Number(e.target.value))} className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100">
                      {[1, 2, 3].map((n) => <option key={n} value={n}>Up to {n}</option>)}
                    </select>
                  </label>
                  <label className="block text-[11px] text-slate-400">
                    Refinement level
                    <select value={refinementLevel} onChange={(e) => setRefinementLevel(Number(e.target.value))} className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100">
                      <option value={1}>1 — fast</option>
                      <option value={2}>2 — finer</option>
                      <option value={3}>3 — finest</option>
                    </select>
                  </label>
                </div>

                <div className="space-y-1 rounded-md bg-slate-950/60 p-2 text-[11px] text-slate-400">
                  <div>{waypoints.length} mandatory waypoint(s) · {zones.filter((z) => z.effective_now).length} exclusion zone(s) in force</div>
                  <div className="text-slate-500">Saved zones are applied to every request (use_saved_zones).</div>
                </div>

                {healthBlocker && (
                  <div className="flex items-start gap-2 rounded-md border border-amber-800/60 bg-amber-950/40 p-2 text-[11px] text-amber-200">
                    {health.kind === 'loading' || health.kind === 'not_ready' ? <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                    {healthBlocker}
                  </div>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={computeCandidates}
                    disabled={!canCompute}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {routeLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RouteIcon className="h-3.5 w-3.5" />}
                    {routeLoading ? 'Computing candidates…' : 'Compute route candidates'}
                  </button>
                  {result && (
                    <button type="button" onClick={clearResult} className="rounded-md border border-slate-700 px-3 text-xs text-slate-300 hover:bg-slate-800">
                      Clear
                    </button>
                  )}
                </div>
                <ErrorAlert error={routeError} onDismiss={() => setRouteError(null)} />
              </>
            )}

            {tab === 'waypoints' && (
              <WaypointPanel waypoints={waypoints} onChange={setWaypoints} adding={mode === 'waypoint'} onToggleAdding={() => toggleMode('waypoint')} />
            )}

            {tab === 'zones' && (
              <ZonePanel
                zones={zones}
                zonesLoading={zonesLoading}
                zonesError={zonesError}
                onReload={reloadZones}
                draft={draft}
                onStartDraft={startDraft}
                onUndoVertex={() => {
                  if (!draft || draft.kind !== 'polygon') return;
                  setDraft({ ...draft, vertices: draft.vertices.slice(0, -1), closed: false });
                  setMode('zone-polygon');
                }}
                onFinishPolygon={finishPolygon}
                onCancelDraft={cancelDraft}
                onRadiusChange={(km) => setDraft((d) => (d && d.kind === 'circle' ? { ...d, radiusKm: km } : d))}
                onCreate={onCreateZone}
                onToggleActive={onToggleZone}
                onDelete={onDeleteZone}
                onFocus={(zone) => setFocus({ kind: 'zone', zone, nonce: Date.now() })}
              />
            )}
          </div>

          <footer className="line-clamp-3 shrink-0 border-t border-slate-800 px-4 py-2 text-[10px] leading-snug text-slate-500" title={catalogue?.provenance}>
            {catalogue ? (
              <>Port catalogue {catalogue.version}: {catalogue.provenance}</>
            ) : catalogueError ? 'Port catalogue unavailable.' : 'Loading port catalogue…'}
          </footer>
        </aside>

        {/* ------------------------------------------------------------ map */}
        <main className="relative h-full flex-1">
          <MapComponent
            origin={origin}
            destination={destination}
            waypoints={waypoints}
            candidates={result?.res.candidates ?? []}
            selectedId={selectedId}
            onSelectCandidate={setSelectedId}
            previousRoute={result?.previous ?? null}
            snapping={result?.res.snapping ?? []}
            zones={zones}
            draft={draft}
            currentPosition={position}
            mode={mode}
            onMapClick={handleMapClick}
            onMapDoubleClick={finishPolygon}
            fitKey={fitKey}
            focus={focus}
          />
        </main>

        {/* ---------------------------------------------------------- right */}
        <aside className="z-10 flex w-[24rem] shrink-0 flex-col overflow-y-auto border-l border-slate-800 bg-slate-900 p-4">
          {routeLoading && !result && (
            <div className="flex items-center gap-2 text-xs text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Computing and validating candidates…</div>
          )}
          {!result && !routeLoading && (
            <div className="mt-10 space-y-2 text-center text-xs text-slate-500">
              <RouteIcon className="mx-auto h-8 w-8 text-slate-700" />
              <p>Choose an origin and destination, add waypoints or exclusion zones if needed, then compute route candidates.</p>
            </div>
          )}
          {result && (
            <div className="space-y-4">
              {(routeLoading || rerouteLoading) && (
                <div className="flex items-center gap-2 text-[11px] text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Updating…</div>
              )}
              <CandidatePanel
                result={result.res}
                kind={result.kind}
                selectedId={selectedId}
                onSelect={setSelectedId}
                zones={zones}
                stale={stale}
                engineReady={engineReady}
                onValidate={(c) => validateRoute({ coordinates: c.coordinates, constraints: CONSTRAINTS })}
              />
              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                  <Ship className="h-3.5 w-3.5" /> Reroute from current position
                </h3>
                <ReroutePanel
                  candidate={selected}
                  routeSetId={result.res.route_set_id}
                  position={position}
                  picking={mode === 'position'}
                  onTogglePick={() => toggleMode('position')}
                  onPlaceAlongRoute={(f) => selected && setPosition(pointAlongRoute(selected.coordinates, f))}
                  speedKn={speedKn}
                  onSpeedChange={setSpeedKn}
                  waypointCount={waypoints.length}
                  onSubmit={doReroute}
                  loading={rerouteLoading}
                  error={rerouteError}
                  onDismissError={() => setRerouteError(null)}
                  engineReady={engineReady}
                />
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export default App;
