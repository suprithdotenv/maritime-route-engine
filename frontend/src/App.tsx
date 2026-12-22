import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { ShieldBan, Ship, X } from 'lucide-react';
import type {
  Candidate, CandidateSetResponse, ConstraintSelection, Endpoint, EvaluateResponse, LonLat, MapMode, Port, Position, ZoneDraft, ZoneOut,
} from './types';
import { type ApiError, evaluateRoutes, getCandidates, reroute, toApiError, validateRoute } from './services/api';
import { useHealth } from './hooks/useHealth';
import { useCatalogue } from './hooks/useCatalogue';
import { useZones } from './hooks/useZones';
import { useVessels } from './hooks/useVessels';
import { MainMap } from './components/maps/MainMap';
import { MapControls } from './components/maps/MapControls';
import type { BasemapId } from './components/maps/basemaps';
import { DraftLayer, EndpointsLayer, PortsLayer, PositionLayer, RoutesLayer, SnapLayer, ZonesLayer } from './components/maps/layers';
import { LeftPanel } from './components/panels/LeftPanel';
import { SearchCard } from './components/panels/SearchCard';
import { PlaceCard } from './components/panels/PlaceCard';
import { DirectionsForm, type RouteOptions } from './components/panels/directions/DirectionsForm';
import { RouteList } from './components/panels/directions/RouteList';
import { EvaluateBar } from './components/panels/directions/EvaluateBar';
import { ReroutePanel } from './components/panels/directions/ReroutePanel';
import { ZonesPanel } from './components/panels/ZonesPanel';
import { VesselsPanel } from './components/panels/VesselsPanel';
import { AboutPanel } from './components/panels/AboutPanel';
import { NavigationMode } from './components/navigation/NavigationMode';
import { PortView } from './components/portview/PortView';
import { Chip } from './components/common/Chip';
import { HealthPill } from './components/common/HealthPill';
import { NoticePill } from './components/common/NoticePill';
import { localInputToIso } from './lib/format';
import { pointAlongRoute } from './lib/geo';

type View = 'home' | 'place' | 'directions' | 'zones' | 'vessels' | 'about';

interface ResultState {
  res: CandidateSetResponse;
  kind: 'candidates' | 'reroute';
  previous: Position[] | null;
  fingerprint: string;
}

const MODE_HINT: Record<MapMode['kind'], string> = {
  none: '',
  pick: 'Click the map (or a port pin) to choose this point',
  'zone-polygon': 'Click to add zone vertices — double-click to finish',
  'zone-circle': 'Click the map to place the circle centre',
  position: 'Click the map to set the vessel’s current position',
};

const nextHourLocal = () => {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
};

const portEndpoint = (p: Port): Endpoint => ({ lon: p.lon, lat: p.lat, label: p.name, portId: p.id });

export function App() {
  const health = useHealth();
  const engineReady = health.kind === 'ready';
  const { catalogue, meta, error: catalogueError } = useCatalogue();
  const zonesApi = useZones(meta?.write_access);
  const vesselsApi = useVessels(meta?.write_access);
  const zones = zonesApi.zones;

  const [map, setMap] = useState<L.Map | null>(null);
  const [basemap, setBasemap] = useState<BasemapId>('map');
  const [view, setView] = useState<View>('home');
  const [collapsed, setCollapsed] = useState(false);
  const [selectedPort, setSelectedPort] = useState<Port | null>(null);
  const [portView, setPortView] = useState<Port | null>(null);
  const [mode, setMode] = useState<MapMode>({ kind: 'none' });
  const [draft, setDraft] = useState<ZoneDraft | null>(null);

  // ------------------------------------------------------------ directions
  const [origin, setOrigin] = useState<Endpoint | null>(null);
  const [destination, setDestination] = useState<Endpoint | null>(null);
  const [stops, setStops] = useState<(Endpoint | null)[]>([]);
  const [options, setOptions] = useState<RouteOptions>({ maxAlternatives: 3, refinementLevel: 1, avoidZones: true });
  const waypoints = useMemo(() => stops.filter((s): s is Endpoint => !!s), [stops]);
  const inlineZones = zonesApi.inlineZones;
  const constraints: ConstraintSelection = useMemo(
    () => (options.avoidZones ? { use_saved_zones: true, inline_zones: inlineZones } : { use_saved_zones: false }),
    [options.avoidZones, inlineZones],
  );

  const [result, setResult] = useState<ResultState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState<{ since: number; label: string } | null>(null);
  const [routeError, setRouteError] = useState<ApiError | null>(null);
  const seq = useRef(0);

  const fingerprint = useMemo(
    () => JSON.stringify({
      o: origin && [origin.lon, origin.lat], d: destination && [destination.lon, destination.lat],
      w: waypoints.map((w) => [w.lon, w.lat]), z: zones.map((z) => [z.id, z.active, z.effective_now, z.updated_at]), a: options.avoidZones,
    }),
    [origin, destination, waypoints, zones, options.avoidZones],
  );
  const routeInputsKey = useMemo(
    () => JSON.stringify({ o: origin && [origin.lon, origin.lat], d: destination && [destination.lon, destination.lat], w: waypoints.map((w) => [w.lon, w.lat]), opt: options }),
    [origin, destination, waypoints, options],
  );
  const stale = !!result && result.fingerprint !== fingerprint;
  const selected: Candidate | null = result?.res.candidates.find((c) => c.id === selectedId) ?? null;

  const fitCandidates = useCallback((cands: Candidate[]) => {
    if (!map || !cands.length) return;
    const pts: [number, number][] = [];
    cands.forEach((c) => c.coordinates.forEach((p) => pts.push([p[1], p[0]])));
    const left = window.innerWidth >= 640 ? 440 : 40;
    const bottom = window.innerWidth >= 640 ? 40 : Math.round(window.innerHeight * 0.6);
    map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [left, 60], paddingBottomRight: [60, bottom], maxZoom: 8 });
  }, [map]);

  const computeCandidates = useCallback(async () => {
    if (!origin || !destination) return;
    const my = ++seq.current;
    setLoading({ since: Date.now(), label: 'Computing ocean route…' });
    setRouteError(null);
    const fp = fingerprint;
    try {
      const res = await getCandidates({
        origin: { lon: origin.lon, lat: origin.lat },
        destination: { lon: destination.lon, lat: destination.lat },
        waypoints: waypoints.map((w) => ({ lon: w.lon, lat: w.lat })),
        constraints,
        refinement_level: options.refinementLevel,
        max_alternatives: options.maxAlternatives,
      });
      if (my !== seq.current) return; // a newer request superseded this one
      setResult({ res, kind: 'candidates', previous: null, fingerprint: fp });
      setSelectedId(res.candidates[0]?.id ?? null);
      setPosition(null);
      fitCandidates(res.candidates);
    } catch (e) {
      if (my === seq.current) setRouteError(toApiError(e));
    } finally {
      if (my === seq.current) setLoading(null);
    }
  }, [origin, destination, waypoints, constraints, options, fingerprint, fitCandidates]);

  // Google-style: routes are requested as soon as origin + destination are set or change.
  const computeRef = useRef(computeCandidates);
  useEffect(() => {
    computeRef.current = computeCandidates;
  });
  useEffect(() => {
    if (view !== 'directions' || !origin || !destination || !engineReady) return;
    const t = setTimeout(() => computeRef.current(), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeInputsKey, engineReady, view === 'directions']);

  // ------------------------------------------------------------- evaluate
  const [vesselId, setVesselId] = useState('');
  const [departure, setDeparture] = useState(nextHourLocal);
  const [evalSpeed, setEvalSpeed] = useState('');
  const [evaluation, setEvaluation] = useState<EvaluateResponse | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalError, setEvalError] = useState<ApiError | null>(null);
  const routeSetId = result?.res.route_set_id ?? null;
  const evaluateRefRef = useRef(vesselsApi.evaluateRef);
  useEffect(() => {
    evaluateRefRef.current = vesselsApi.evaluateRef;
  });
  const hasCandidates = !!result?.res.candidates.length;
  useEffect(() => {
    setEvaluation(null);
    setEvalError(null);
    const dep = localInputToIso(departure);
    if (!routeSetId || !hasCandidates || !vesselId || !dep) return;
    const sp = Number(evalSpeed);
    const vesselRef = evaluateRefRef.current(vesselId);
    let alive = true;
    const t = setTimeout(async () => {
      setEvalLoading(true);
      try {
        const r = await evaluateRoutes({ route_set_id: routeSetId, ...vesselRef, departure_time: dep, speed_kn: evalSpeed !== '' && sp > 0 ? sp : null });
        if (alive) setEvaluation(r);
      } catch (e) {
        if (alive) setEvalError(toApiError(e));
      } finally {
        if (alive) setEvalLoading(false);
      }
    }, 500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [routeSetId, hasCandidates, vesselId, departure, evalSpeed]);

  // -------------------------------------------------------------- reroute
  const [position, setPosition] = useState<LonLat | null>(null);
  const [rerouteSpeed, setRerouteSpeed] = useState('');
  const [rerouteLoading, setRerouteLoading] = useState(false);
  const [rerouteError, setRerouteError] = useState<ApiError | null>(null);
  const doReroute = async () => {
    if (!result || !selected || !position || !destination) return;
    const my = ++seq.current;
    setRerouteLoading(true);
    setRerouteError(null);
    setLoading({ since: Date.now(), label: 'Rerouting from the current position…' });
    try {
      const sp = Number(rerouteSpeed);
      const res = await reroute({
        current_position: position,
        destination: { lon: destination.lon, lat: destination.lat },
        waypoints: waypoints.map((w) => ({ lon: w.lon, lat: w.lat })),
        previous_route_set_id: result.res.route_set_id,
        previous_candidate_id: selected.id,
        constraints,
        speed_kn: rerouteSpeed !== '' && sp > 0 ? sp : null,
        refinement_level: options.refinementLevel,
        max_alternatives: options.maxAlternatives,
      });
      if (my !== seq.current) return;
      setResult({ res, kind: 'reroute', previous: selected.coordinates, fingerprint });
      setSelectedId(res.candidates[0]?.id ?? null);
      fitCandidates(res.candidates);
    } catch (e) {
      if (my === seq.current) setRerouteError(toApiError(e));
    } finally {
      if (my === seq.current) {
        setRerouteLoading(false);
        setLoading(null);
      }
    }
  };

  // ----------------------------------------------------------- navigation
  const [nav, setNav] = useState<Candidate | null>(null);
  const navVessel = vesselsApi.vessels.find((v) => v.id === vesselId);
  const navSpeed = evaluation?.speed_kn ?? navVessel?.service_speed_kn ?? 14;
  const navSpeedSource = evaluation ? 'evaluate request' : navVessel ? `${navVessel.name} service speed` : 'default';
  const navEval = nav ? evaluation?.evaluations.find((e) => e.candidate_id === nav.id) : undefined;
  const navEtaIso = navEval && evaluation && navEval.eta.value !== null && !navEval.eta.abstained
    ? new Date(new Date(evaluation.departure_time).getTime() + navEval.eta.value * 3600e3).toISOString() : null;

  // ------------------------------------------------------------- map input
  const setPick = (target: 'origin' | 'destination' | number) => setMode({ kind: 'pick', target });
  const assignPick = (target: 'origin' | 'destination' | number, e: Endpoint) => {
    if (target === 'origin') setOrigin(e);
    else if (target === 'destination') setDestination(e);
    else setStops((s) => s.map((x, i) => (i === target ? e : x)));
  };

  const handleMapClick = (c: LonLat) => {
    switch (mode.kind) {
      case 'pick':
        assignPick(mode.target, { ...c, label: 'Dropped pin' });
        setMode({ kind: 'none' });
        break;
      case 'zone-polygon':
        setDraft((d) => {
          if (!d || d.kind !== 'polygon' || d.closed) return d;
          const last = d.vertices[d.vertices.length - 1];
          if (last && last[0] === c.lon && last[1] === c.lat) return d; // dblclick emits duplicate clicks
          return { ...d, vertices: [...d.vertices, [c.lon, c.lat]] };
        });
        break;
      case 'zone-circle':
        setDraft((d) => (d && d.kind === 'circle' ? { ...d, center: [c.lon, c.lat] } : d));
        break;
      case 'position':
        setPosition(c);
        setMode({ kind: 'none' });
        break;
      default:
        break;
    }
  };

  const onPortClick = (p: Port) => {
    if (mode.kind === 'pick') {
      assignPick(mode.target, portEndpoint(p));
      setMode({ kind: 'none' });
      return;
    }
    if (mode.kind !== 'none') return handleMapClick({ lon: p.lon, lat: p.lat });
    openPlace(p);
  };

  const openPlace = (p: Port) => {
    setSelectedPort(p);
    setView('place');
    setCollapsed(false);
    map?.flyTo([p.lat, p.lon], Math.max(map.getZoom(), 9), { duration: 0.8 });
  };

  const finishPolygon = () => {
    setDraft((d) => (d && d.kind === 'polygon' && d.vertices.length >= 3 ? { ...d, closed: true } : d));
    setMode((m) => (m.kind === 'zone-polygon' ? { kind: 'none' } : m));
  };
  const cancelDraft = () => {
    setDraft(null);
    setMode((m) => (m.kind === 'zone-polygon' || m.kind === 'zone-circle' ? { kind: 'none' } : m));
  };

  const openDirections = (patch?: { origin?: Endpoint; destination?: Endpoint }) => {
    if (patch?.origin) setOrigin(patch.origin);
    if (patch?.destination) setDestination(patch.destination);
    setView('directions');
    setCollapsed(false);
  };

  const closeDirections = () => {
    seq.current++;
    setLoading(null);
    setResult(null);
    setSelectedId(null);
    setRouteError(null);
    setPosition(null);
    setMode({ kind: 'none' });
    setView(selectedPort ? 'place' : 'home');
  };

  const goView = (v: View) => {
    if (v !== 'zones' && draft) cancelDraft();
    if (mode.kind === 'pick' || mode.kind === 'position') setMode({ kind: 'none' });
    setView(v);
    setCollapsed(false);
  };

  const recenter = () => {
    if (!map) return;
    if (result?.res.candidates.length && view === 'directions') return fitCandidates(result.res.candidates);
    if (selectedPort) return map.flyTo([selectedPort.lat, selectedPort.lon], 10, { duration: 0.6 });
    const pts = [origin, destination, ...waypoints].filter((x): x is Endpoint => !!x).map((e) => [e.lat, e.lon] as [number, number]);
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [80, 80] });
    else if (pts.length === 1) map.setView(pts[0], 8);
    else map.setView([22, 60], 3);
  };

  const zoneName = zonesApi.zoneName;
  const zonesInForce = zones.filter((z) => z.effective_now).length;
  const panelOpen = view !== 'home' && !nav;
  const showResults = view === 'directions';

  // ----------------------------------------------------------------- render
  const panelContent = (() => {
    switch (view) {
      case 'place':
        return selectedPort ? (
          <>
            <div className="sticky top-0 z-10 bg-white p-2 sm:p-3">
              <SearchCard embedded selectedPort={selectedPort} onPickPort={openPlace} onClearPort={() => { setSelectedPort(null); setView('home'); }}
                onDirections={() => openDirections({ destination: portEndpoint(selectedPort) })} onOpenTool={(t) => goView(t)} />
            </div>
            <PlaceCard
              port={selectedPort}
              provenance={catalogue?.provenance ?? null}
              catalogueVersion={catalogue?.version ?? null}
              onClose={() => { setSelectedPort(null); setView('home'); }}
              onDirectionsTo={() => openDirections({ destination: portEndpoint(selectedPort) })}
              onDirectionsFrom={() => openDirections({ origin: portEndpoint(selectedPort) })}
              onPortView={() => setPortView(selectedPort)}
            />
          </>
        ) : null;
      case 'directions':
        return (
          <>
            <DirectionsForm
              origin={origin}
              destination={destination}
              stops={stops}
              onOrigin={setOrigin}
              onDestination={setDestination}
              onStops={setStops}
              onSwap={() => { setOrigin(destination); setDestination(origin); }}
              mode={mode}
              onPick={setPick}
              maxStops={meta?.limits.max_waypoints ?? 10}
              options={options}
              onOptions={setOptions}
              zonesInForce={zonesInForce}
              onClose={closeDirections}
              onOpenZones={() => goView('zones')}
            />
            {!engineReady && (
              <div className="mx-4 mb-3 rounded-lg bg-[#fef7e0] p-3 text-xs text-gtext">
                {health.kind === 'not_ready' ? 'The routing engine is still loading (HTTP 503 from /api/v1/health). Routes will be computed when it is ready.'
                  : health.kind === 'unreachable' ? `The API is unreachable: ${health.message}` : 'Checking routing engine readiness…'}
              </div>
            )}
            {!result && !loading && !routeError && engineReady && (
              <p className="border-t-8 border-[#f1f3f4] px-4 py-6 text-center text-sm text-gsub">
                {origin && destination ? 'Preparing routes…' : 'Choose a starting port and a destination — search, or pick on the map.'}
              </p>
            )}
            <RouteList
              result={result?.res ?? null}
              kind={result?.kind ?? 'candidates'}
              loading={loading}
              error={routeError}
              onDismissError={() => setRouteError(null)}
              stale={stale}
              onRefresh={computeCandidates}
              selectedId={selectedId}
              onSelect={setSelectedId}
              evaluation={evaluation}
              onStart={(c) => { setSelectedId(c.id); setMode({ kind: 'none' }); setNav(c); }}
              onValidate={(c) => validateRoute({ coordinates: c.coordinates, constraints })}
              engineReady={engineReady}
              zoneName={zoneName}
              evaluateSlot={
                <EvaluateBar
                  vessels={vesselsApi.vessels}
                  vesselId={vesselId}
                  onVessel={setVesselId}
                  departure={departure}
                  onDeparture={setDeparture}
                  speedKn={evalSpeed}
                  onSpeed={setEvalSpeed}
                  onCreateVessel={vesselsApi.create}
                  loading={evalLoading}
                  error={evalError}
                  notice={evaluation?.notice ?? null}
                />
              }
              rerouteSlot={(c) => (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-gsub">Reroute</div>
                  <ReroutePanel
                    candidate={c}
                    routeSetId={result?.res.route_set_id ?? null}
                    position={position}
                    picking={mode.kind === 'position'}
                    onTogglePick={() => setMode((m) => (m.kind === 'position' ? { kind: 'none' } : { kind: 'position' }))}
                    onPlaceAlongRoute={(f) => setPosition(pointAlongRoute(c.coordinates, f))}
                    speedKn={rerouteSpeed}
                    onSpeedChange={setRerouteSpeed}
                    onSubmit={doReroute}
                    loading={rerouteLoading}
                    error={rerouteError}
                    onDismissError={() => setRerouteError(null)}
                    engineReady={engineReady}
                  />
                </div>
              )}
            />
          </>
        );
      case 'zones':
        return (
          <ZonesPanel
            zones={zones}
            zonesLoading={zonesApi.loading}
            zonesError={zonesApi.error}
            onReload={zonesApi.reload}
            draft={draft}
            onStartDraft={(kind) => {
              setDraft(kind === 'polygon' ? { kind, vertices: [], closed: false } : { kind, center: null, radiusKm: 50 });
              setMode({ kind: kind === 'polygon' ? 'zone-polygon' : 'zone-circle' });
            }}
            onUndoVertex={() => {
              if (!draft || draft.kind !== 'polygon') return;
              setDraft({ ...draft, vertices: draft.vertices.slice(0, -1), closed: false });
              setMode({ kind: 'zone-polygon' });
            }}
            onFinishPolygon={finishPolygon}
            onCancelDraft={cancelDraft}
            onRadiusChange={(km) => setDraft((d) => (d && d.kind === 'circle' ? { ...d, radiusKm: km } : d))}
            onCreate={async (body) => { await zonesApi.create(body); cancelDraft(); }}
            isEditable={zonesApi.isEditable}
            localMode={zonesApi.localMode}
            onToggleActive={zonesApi.toggle}
            onDelete={zonesApi.remove}
            onFocus={(z: ZoneOut) => {
              const b = L.geoJSON(z.geometry as unknown as GeoJSON.GeoJsonObject).getBounds();
              if (b.isValid()) map?.fitBounds(b, { paddingTopLeft: [440, 60], paddingBottomRight: [60, 60], maxZoom: 9 });
            }}
            onBack={() => goView(result || origin || destination ? 'directions' : selectedPort ? 'place' : 'home')}
          />
        );
      case 'vessels':
        return <VesselsPanel vessels={vesselsApi.vessels} loading={vesselsApi.loading} error={vesselsApi.error} isEditable={vesselsApi.isEditable} localMode={vesselsApi.localMode} onCreate={vesselsApi.create} onDelete={vesselsApi.remove} onBack={() => goView(result ? 'directions' : 'home')} />;
      case 'about':
        return <AboutPanel meta={meta} catalogueVersion={catalogue?.version ?? null} provenance={catalogue?.provenance ?? null} dataLimitations={result?.res.data_limitations ?? []} onBack={() => goView(result ? 'directions' : 'home')} />;
      default:
        return null;
    }
  })();

  const chipsLeft = panelOpen && !collapsed ? 'sm:left-[432px]' : 'sm:left-[412px]';

  return (
    <div className="relative h-screen w-screen overflow-hidden">
      <MainMap
        basemap={basemap}
        onReady={setMap}
        onClick={handleMapClick}
        onDoubleClick={() => mode.kind === 'zone-polygon' && finishPolygon()}
        crosshair={mode.kind !== 'none'}
        disableDoubleClickZoom={mode.kind === 'zone-polygon'}
      />

      {/* Map layers */}
      <ZonesLayer map={map} zones={zones} />
      <DraftLayer map={map} draft={draft} />
      {(showResults || nav) && (
        <RoutesLayer map={map} candidates={nav ? [nav] : result?.res.candidates ?? []} selectedId={nav ? nav.id : selectedId}
          onSelect={setSelectedId} previous={nav ? null : result?.previous ?? null} interactive={!nav && mode.kind === 'none'} />
      )}
      {showResults && !nav && <SnapLayer map={map} snapping={result?.res.snapping ?? []} />}
      {(showResults || nav) && <EndpointsLayer map={map} origin={origin} destination={destination} stops={waypoints} />}
      <PortsLayer map={map} ports={catalogue?.ports ?? []} selectedId={selectedPort?.id ?? null} onClick={onPortClick} />
      {!nav && <PositionLayer map={map} position={position} />}

      {!nav && (
        <>
          {view === 'home' && (
            <div className="absolute left-3 right-3 top-3 z-[600] sm:right-auto sm:w-[392px]">
              <SearchCard selectedPort={null} onPickPort={openPlace} onClearPort={() => undefined} onDirections={() => openDirections()} onOpenTool={(t) => goView(t)} />
            </div>
          )}
          {panelOpen && <LeftPanel collapsed={collapsed} onToggleCollapsed={() => setCollapsed(!collapsed)}>{panelContent}</LeftPanel>}

          <div className={`absolute right-3 top-3 z-[500] hidden items-center gap-2 sm:flex ${chipsLeft}`}>
            <Chip icon={<ShieldBan className="h-4 w-4 text-[#d93025]" />} active={view === 'zones'} onClick={() => goView('zones')} className="shadow-md">
              Exclusion zones{zones.length ? ` · ${zonesInForce}/${zones.length}` : ''}
            </Chip>
            <Chip icon={<Ship className="h-4 w-4 text-gsub" />} active={view === 'vessels'} onClick={() => goView('vessels')} className="shadow-md">
              Vessels{vesselsApi.vessels.length ? ` · ${vesselsApi.vessels.length}` : ''}
            </Chip>
            <div className="ml-auto"><HealthPill health={health} /></div>
          </div>

          {mode.kind !== 'none' && (
            <div className="absolute left-1/2 top-16 z-[650] flex -translate-x-1/2 items-center gap-3 rounded-full bg-[#202124] py-2 pl-4 pr-2 text-sm text-white shadow-lg sm:top-3">
              {MODE_HINT[mode.kind]}
              <button type="button" onClick={() => (mode.kind.startsWith('zone') ? cancelDraft() : setMode({ kind: 'none' }))} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15" aria-label="Cancel">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {catalogueError && (
            <div className="absolute left-1/2 top-16 z-[650] -translate-x-1/2 rounded-full bg-[#fce8e6] px-4 py-2 text-sm text-[#a50e0e] shadow">
              Port catalogue unavailable: {catalogueError.message}
            </div>
          )}
        </>
      )}

      <MapControls map={map} basemap={basemap} onBasemap={setBasemap} onRecenter={recenter} bottomOffset={nav ? 150 : 0} />
      {!nav && (
        <div className="pointer-events-none absolute bottom-6 left-1/2 z-[450] hidden -translate-x-1/2 sm:block">
          <div className="pointer-events-auto"><NoticePill /></div>
        </div>
      )}
      {!nav && panelOpen === false && (
        <div className="absolute bottom-24 left-3 z-[450] sm:hidden"><NoticePill /></div>
      )}

      {nav && (
        <NavigationMode
          map={map}
          candidate={nav}
          passages={meta?.passages ?? []}
          originLabel={origin?.label ?? 'origin'}
          destLabel={destination?.label ?? 'destination'}
          stopLabels={waypoints.map((w) => w.label)}
          speedKn={navSpeed}
          speedSource={navSpeedSource}
          departureIso={evaluation?.departure_time ?? null}
          etaFromEvaluateIso={navEtaIso}
          onExit={() => { setNav(null); if (result) fitCandidates(result.res.candidates); }}
        />
      )}

      {portView && <PortView port={portView} provenance={catalogue?.provenance ?? null} onClose={() => setPortView(null)} />}
    </div>
  );
}

export default App;
