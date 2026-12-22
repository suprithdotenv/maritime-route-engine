import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Anchor, Box, ChevronUp, Info, Route as RouteIcon, ShieldBan, Ship, X } from 'lucide-react';
import type {
  Candidate, CandidateSetResponse, ConstraintSelection, Endpoint, EvaluateResponse, LonLat, MapMode, Port, Position, ZoneDraft, ZoneOut,
} from './types';
import { type ApiError, type PortIndexEntry, evaluateRoutes, getCandidates, getPort, reroute, toApiError, validateRoute } from './services/api';
import { useHealth } from './hooks/useHealth';
import { useCatalogue } from './hooks/useCatalogue';
import { useZones } from './hooks/useZones';
import { useVessels } from './hooks/useVessels';
import { useMediaQuery } from './hooks/useMediaQuery';
import { MainMap, type ProjectionId } from './components/maps/MainMap';
import { MapControls } from './components/maps/MapControls';
import { setPortScene3D, type BasemapId } from './components/maps/style';
import { fitTo, type MapInstance, type Padding } from './components/maps/overlay';
import {
  DraftLayer, EndpointsLayer, PORT_HIT, PortsLayer, PositionLayer, ROUTE_HIT, RoutesLayer, SnapLayer, ZonesLayer,
} from './components/maps/layers';
import { PortCard } from './components/ports/PortCard';
import { PortMedia, type MediaTab } from './components/ports/PortMedia';
import { NO_FILTER, PortExplorer, applyPortFilter, type PortFilter } from './components/ports/PortExplorer';
import { DirectionsForm, type RouteOptions } from './components/panels/directions/DirectionsForm';
import { RouteList } from './components/panels/directions/RouteList';
import { RouteSummary } from './components/panels/directions/RouteSummary';
import { EvaluateBar } from './components/panels/directions/EvaluateBar';
import { ReroutePanel } from './components/panels/directions/ReroutePanel';
import { ZonesPanel } from './components/panels/ZonesPanel';
import { VesselsPanel } from './components/panels/VesselsPanel';
import { AboutPanel } from './components/panels/AboutPanel';
import { NavigationMode } from './components/navigation/NavigationMode';
import { HealthPill } from './components/common/HealthPill';
import { NoticePill } from './components/common/NoticePill';
import { Logo } from './components/common/Logo';
import { Toaster } from './components/common/Toaster';
import { useToasts } from './hooks/useToasts';
import { localInputToIso } from './lib/format';
import { pointAlongRoute } from './lib/geo';

type View = 'directions' | 'ports' | 'place' | 'zones' | 'vessels' | 'about';

interface ResultState {
  res: CandidateSetResponse;
  kind: 'candidates' | 'reroute';
  previous: Position[] | null;
  fingerprint: string;
}

const MODE_HINT: Record<MapMode['kind'], string> = {
  none: '',
  pick: 'Click a point in the water, or a port, to choose it',
  'zone-polygon': 'Click to add zone corners · double-click to finish',
  'zone-circle': 'Click the map to place the circle centre',
  position: 'Click the map to set the vessel’s current position',
};

const LEFT_W = 380;
const RIGHT_W = 392;

const nextHourLocal = () => {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
};

const portEndpoint = (p: Pick<Port, 'id' | 'name' | 'lon' | 'lat'>): Endpoint => ({ lon: p.lon, lat: p.lat, label: p.name, portId: p.id });

/** All positions of a GeoJSON geometry (for fitting zones). */
function geometryPositions(g: unknown): Position[] {
  const out: Position[] = [];
  const walk = (c: unknown) => {
    if (Array.isArray(c) && typeof c[0] === 'number') out.push([c[0] as number, c[1] as number]);
    else if (Array.isArray(c)) c.forEach(walk);
  };
  walk((g as { coordinates?: unknown })?.coordinates);
  return out;
}

export function App() {
  const health = useHealth();
  const engineReady = health.kind === 'ready';
  const { catalogue, meta, error: catalogueError } = useCatalogue();
  const zonesApi = useZones(meta?.write_access);
  const vesselsApi = useVessels(meta?.write_access);
  const zones = zonesApi.zones;
  const { toasts, push: toast, dismiss: dismissToast } = useToasts();

  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const isMobile = !useMediaQuery('(min-width: 640px)');

  const [map, setMap] = useState<MapInstance | null>(null);
  const [basemap, setBasemap] = useState<BasemapId>('chart');
  const [projection, setProjection] = useState<ProjectionId>('globe');
  const [view, setView] = useState<View>('directions');
  const [sheetOpen, setSheetOpen] = useState(true);
  const [selectedPort, setSelectedPort] = useState<Port | null>(null);
  const [media, setMedia] = useState<{ port: Port; tab: MediaTab } | null>(null);
  const [portFilter, setPortFilter] = useState<PortFilter>(NO_FILTER);
  const [in3D, setIn3D] = useState<{ prevBasemap: BasemapId } | null>(null);
  const portReq = useRef(0);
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
  const [position, setPosition] = useState<LonLat | null>(null); // reroute: vessel's current position

  const fingerprint = useMemo(
    () => JSON.stringify({
      o: origin && [origin.lon, origin.lat], d: destination && [destination.lon, destination.lat],
      w: waypoints.map((w) => [w.lon, w.lat]), z: zones.map((z) => [z.id, z.active, z.effective_now, z.updated_at]), a: options.avoidZones,
      r: options.refinementLevel, n: options.maxAlternatives,
    }),
    [origin, destination, waypoints, zones, options],
  );
  const stale = !!result && result.fingerprint !== fingerprint;
  const selected: Candidate | null = result?.res.candidates.find((c) => c.id === selectedId) ?? null;
  const resultsVisible = view === 'directions' && !!(loading || result || routeError);
  const rightPanel = isDesktop && resultsVisible;

  const padding = useCallback((withResults = resultsVisible): Padding => {
    if (isMobile) return { top: 76, left: 28, right: 28, bottom: Math.round(window.innerHeight * 0.5) };
    if (isDesktop) return { top: 84, left: LEFT_W + 40, right: (withResults ? RIGHT_W : 0) + 72, bottom: 48 };
    return { top: 84, left: LEFT_W + 40, right: 72, bottom: 48 };
  }, [isMobile, isDesktop, resultsVisible]);

  const fitCandidates = useCallback((cands: Candidate[]) => {
    if (!map || !cands.length) return;
    fitTo(map, cands.map((c) => c.coordinates), padding(true), 8); // results panel is (about to be) open
  }, [map, padding]);

  const computeCandidates = useCallback(async () => {
    if (!origin || !destination) return;
    const my = ++seq.current;
    setLoading({ since: Date.now(), label: 'Computing the ocean route' });
    setRouteError(null);
    setMode({ kind: 'none' });
    if (isMobile) setSheetOpen(true);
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
      if (my !== seq.current) return; // superseded by a newer request
      setResult({ res, kind: 'candidates', previous: null, fingerprint: fp });
      setSelectedId(res.candidates[0]?.id ?? null);
      setPosition(null);
      if (isMobile && res.candidates.length && map) {
        // Phones: drop the sheet to its peek bar (it shows the distance) so the route itself is visible.
        setSheetOpen(false);
        fitTo(map, res.candidates.map((c) => c.coordinates), { top: 76, left: 28, right: 64, bottom: 96 }, 8);
      } else fitCandidates(res.candidates);
      if (res.candidates.length) {
        const secs = res.timings_ms?.total_ms ? ` in ${(res.timings_ms.total_ms / 1000).toFixed(1)} s` : '';
        toast('ok', `${res.candidates.length} route${res.candidates.length > 1 ? 's' : ''} found${secs}`);
      }
    } catch (e) {
      if (my === seq.current) setRouteError(toApiError(e));
    } finally {
      if (my === seq.current) setLoading(null);
    }
  }, [origin, destination, waypoints, constraints, options, fingerprint, fitCandidates, isMobile, toast, map]);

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
  const [rerouteSpeed, setRerouteSpeed] = useState('');
  const [rerouteLoading, setRerouteLoading] = useState(false);
  const [rerouteError, setRerouteError] = useState<ApiError | null>(null);
  const doReroute = async () => {
    if (!result || !selected || !position || !destination) return;
    const my = ++seq.current;
    setRerouteLoading(true);
    setRerouteError(null);
    setLoading({ since: Date.now(), label: 'Rerouting from the current position' });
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
      if (res.candidates.length) toast('ok', 'Rerouted from the current position');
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
  const setPick = (target: 'origin' | 'destination' | number) => {
    setMode({ kind: 'pick', target });
    if (isMobile) setSheetOpen(false);
  };
  const assignPick = (target: 'origin' | 'destination' | number, e: Endpoint) => {
    if (target === 'origin') setOrigin(e);
    else if (target === 'destination') setDestination(e);
    else setStops((s) => s.map((x, i) => (i === target ? e : x)));
    if (isMobile) setSheetOpen(true);
  };

  const handleMapClick = (c: LonLat) => {
    switch (mode.kind) {
      case 'pick':
        assignPick(mode.target, { ...c, label: 'Point on map' });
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
        if (isMobile) setSheetOpen(true);
        break;
      default:
        break;
    }
  };

  const portIndex = catalogue?.ports;
  const indexById = useMemo(() => new Map((portIndex ?? []).map((p) => [p.id, p])), [portIndex]);
  const mapPorts = useMemo(() => applyPortFilter(portIndex ?? [], portFilter), [portIndex, portFilter]);

  /** Smooth global-to-port camera move (flyTo arcs out and back in), beside the side panel. */
  const flyToPort = (p: { lon: number; lat: number }, zoom = 12.5) => {
    map?.flyTo({ center: [p.lon, p.lat], zoom, pitch: 0, bearing: 0, speed: 0.9, curve: 1.6, padding: padding(false), essential: true });
  };

  const openPort = async (id: string) => {
    const req = ++portReq.current;
    const hint = indexById.get(id);
    if (hint) flyToPort(hint);
    try {
      const p = await getPort(id);
      if (req !== portReq.current) return;
      setSelectedPort(p);
      setView('place');
      setSheetOpen(true);
      if (!hint) flyToPort(p);
    } catch (e) {
      toast('warn', `Port details could not be loaded: ${toApiError(e).message}`, 6000);
    }
  };

  const zoomToPorts = (ports: PortIndexEntry[]) => {
    if (!map || !ports.length) return;
    fitTo(map, [ports.map((p) => [p.lon, p.lat] as Position)], padding(false), 7);
  };

  const exit3D = () => {
    if (!map || !in3D) return;
    setPortScene3D(map, false);
    map.easeTo({ pitch: 0, bearing: 0, duration: 900 });
    setBasemap(in3D.prevBasemap);
    setIn3D(null);
  };
  const explore3D = (p: Port) => {
    if (!map) return;
    if (in3D) return exit3D();
    setIn3D({ prevBasemap: basemap });
    setBasemap('imagery');
    setMedia(null);
    setPortScene3D(map, true);
    map.flyTo({ center: [p.lon, p.lat], zoom: 15.4, pitch: 60, bearing: -25, speed: 0.8, curve: 1.6, padding: padding(false), essential: true });
  };

  const onPortClick = (id: string) => {
    const p = indexById.get(id);
    if (!p) return;
    if (mode.kind === 'pick') {
      assignPick(mode.target, portEndpoint(p));
      setMode({ kind: 'none' });
      return;
    }
    if (mode.kind !== 'none') return handleMapClick({ lon: p.lon, lat: p.lat });
    openPort(id);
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
    setSheetOpen(true);
  };

  const resetRoute = () => {
    seq.current++;
    setLoading(null);
    setResult(null);
    setSelectedId(null);
    setRouteError(null);
    setPosition(null);
    setOrigin(null);
    setDestination(null);
    setStops([]);
    setEvaluation(null);
    setMode({ kind: 'none' });
  };

  const goView = (v: View) => {
    if (v !== 'zones' && draft) cancelDraft();
    if (mode.kind === 'pick' || mode.kind === 'position') setMode({ kind: 'none' });
    setView(v);
    setSheetOpen(true);
  };

  const recenter = () => {
    if (!map) return;
    if (result?.res.candidates.length && view === 'directions') return fitCandidates(result.res.candidates);
    if (selectedPort && view === 'place') return map.flyTo({ center: [selectedPort.lon, selectedPort.lat], zoom: 9, duration: 900 });
    const pts = [origin, destination, ...waypoints].filter((x): x is Endpoint => !!x).map((e) => [e.lon, e.lat] as Position);
    if (pts.length) return fitTo(map, [pts], padding(), 6);
    map.flyTo({ center: [55, 20], zoom: isMobile ? 1.2 : 1.9, duration: 1200 });
  };
  const recenterLabel = result?.res.candidates.length && view === 'directions' ? 'Fit to route' : 'Reset view';

  // Esc cancels map picking / drawing.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || mode.kind === 'none') return;
      if (mode.kind.startsWith('zone')) cancelDraft();
      else setMode({ kind: 'none' });
      if (isMobile) setSheetOpen(true);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const zoneName = zonesApi.zoneName;
  const zonesInForce = zones.filter((z) => z.effective_now).length;
  const engineNote = health.kind === 'not_ready' ? 'The routing engine is still loading its data. You can calculate once it is ready.'
    : health.kind === 'unreachable' ? 'The routing API cannot be reached right now.' : health.kind === 'loading' ? 'Connecting to the routing engine…' : null;

  // ----------------------------------------------------------------- render
  const results = (
    <>
      {result && !loading && result.res.candidates.length > 0 && (
        <RouteSummary result={result.res} selected={selected} origin={origin} destination={destination} stops={waypoints} />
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
            <div className="text-[11px] font-medium uppercase tracking-wide text-muted">Reroute</div>
            <ReroutePanel
              candidate={c}
              routeSetId={result?.res.route_set_id ?? null}
              position={position}
              picking={mode.kind === 'position'}
              onTogglePick={() => {
                setMode((m) => (m.kind === 'position' ? { kind: 'none' } : { kind: 'position' }));
                if (isMobile) setSheetOpen(false);
              }}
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

  const panelContent = (() => {
    switch (view) {
      case 'place':
        return selectedPort ? (
          <PortCard
            port={selectedPort}
            in3D={!!in3D}
            onClose={() => { setSelectedPort(null); setView('ports'); }}
            onUseDestination={() => openDirections({ destination: portEndpoint(selectedPort) })}
            onUseOrigin={() => openDirections({ origin: portEndpoint(selectedPort) })}
            onShowOnMap={() => { if (in3D) exit3D(); flyToPort(selectedPort, 13); }}
            onExplore3D={() => explore3D(selectedPort)}
            onStreetLevel={() => setMedia({ port: selectedPort, tab: 'street' })}
            onPhotos={() => setMedia({ port: selectedPort, tab: 'photos' })}
          />
        ) : null;
      case 'ports':
        return (
          <PortExplorer
            index={portIndex ?? []}
            filter={portFilter}
            onFilter={setPortFilter}
            onOpen={openPort}
            onZoomTo={zoomToPorts}
            selectedId={selectedPort?.id ?? null}
          />
        );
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
              onOpenZones={() => goView('zones')}
              onCalculate={computeCandidates}
              onReset={resetRoute}
              calculating={!!loading && !rerouteLoading}
              engineReady={engineReady}
              engineNote={engineNote}
              hasResult={!!result}
              stale={stale}
            />
            {!isDesktop && resultsVisible && <div className="border-t border-line">{results}</div>}
            {!resultsVisible && (
              <div className="border-t border-line px-4 py-5 text-xs leading-relaxed text-muted">
                <p className="mb-2 font-medium text-ink">Tips</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>Click a cyan port on the map to see it and route from or to it.</li>
                  <li>Coordinates work too: <span className="font-mono text-ink/80">35.9, 14.5</span> or <span className="font-mono text-ink/80">1.26N 103.85E</span>.</li>
                  <li>Points inland are moved to the nearest navigable water, and the move is shown on the map.</li>
                </ul>
              </div>
            )}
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
              if (isMobile) setSheetOpen(false);
            }}
            onUndoVertex={() => {
              if (!draft || draft.kind !== 'polygon') return;
              setDraft({ ...draft, vertices: draft.vertices.slice(0, -1), closed: false });
              setMode({ kind: 'zone-polygon' });
            }}
            onFinishPolygon={finishPolygon}
            onCancelDraft={cancelDraft}
            onRadiusChange={(km) => setDraft((d) => (d && d.kind === 'circle' ? { ...d, radiusKm: km } : d))}
            onCreate={async (body) => { await zonesApi.create(body); cancelDraft(); toast('ok', 'Exclusion zone saved'); }}
            isEditable={zonesApi.isEditable}
            localMode={zonesApi.localMode}
            onToggleActive={zonesApi.toggle}
            onDelete={zonesApi.remove}
            onFocus={(z: ZoneOut) => {
              const pts = geometryPositions(z.geometry);
              if (map && pts.length) fitTo(map, [pts], padding(), 9);
            }}
            onBack={() => goView('directions')}
          />
        );
      case 'vessels':
        return <VesselsPanel vessels={vesselsApi.vessels} loading={vesselsApi.loading} error={vesselsApi.error} isEditable={vesselsApi.isEditable} localMode={vesselsApi.localMode} onCreate={vesselsApi.create} onDelete={vesselsApi.remove} onBack={() => goView('directions')} />;
      case 'about':
        return <AboutPanel meta={meta} catalogueVersion={catalogue?.version ?? null} provenance={catalogue?.provenance ?? null} dataLimitations={result?.res.data_limitations ?? []} onBack={() => goView('directions')} />;
      default:
        return null;
    }
  })();

  const tabs: { id: View; label: string; icon: typeof RouteIcon; badge?: string }[] = [
    { id: 'directions', label: 'Route', icon: RouteIcon },
    { id: 'ports', label: 'Ports', icon: Anchor },
    { id: 'zones', label: 'Zones', icon: ShieldBan, badge: zones.length ? `${zonesInForce}` : undefined },
    { id: 'vessels', label: 'Vessels', icon: Ship, badge: vesselsApi.vessels.length ? `${vesselsApi.vessels.length}` : undefined },
    { id: 'about', label: 'About', icon: Info },
  ];
  const activeTab: View = view === 'place' ? 'ports' : view;
  const controlsRight = rightPanel ? RIGHT_W + 24 : 12;

  return (
    <div
      className="viq-planner relative h-full w-full overflow-hidden bg-abyss"
      style={{
        // Keep the map's attribution and scale visible beside the panels (licence requirement for the attribution).
        // Phones and desktop alike: sit left of the map button column (40 px wide + margins).
        ['--viq-br-right' as string]: `${nav ? 0 : (rightPanel ? RIGHT_W + 24 : 0) + 56}px`,
        ['--viq-br-bottom' as string]: nav ? '0px' : isMobile ? (sheetOpen ? '68svh' : '64px') : '40px',
      }}
    >
      <MainMap
        basemap={basemap}
        projection={projection}
        onReady={(m) => {
          setMap(m);
          // Centre the opening view in the space beside the planning panel rather than behind it.
          if (m && window.innerWidth >= 640) m.panBy([-(LEFT_W / 2), 0], { duration: 0 });
        }}
        onClick={handleMapClick}
        onDoubleClick={() => mode.kind === 'zone-polygon' && finishPolygon()}
        featureLayers={mode.kind === 'none' ? [PORT_HIT, ROUTE_HIT] : [PORT_HIT]}
        crosshair={mode.kind !== 'none'}
        disableDoubleClickZoom={mode.kind === 'zone-polygon'}
        onError={() => toast('warn', 'Some map data could not be loaded. Routing still works.', 7000)}
      />

      {/* Map overlays */}
      <ZonesLayer map={map} zones={zones} />
      <DraftLayer map={map} draft={draft} />
      {(view === 'directions' || nav) && (
        <RoutesLayer map={map} candidates={nav ? [nav] : result?.res.candidates ?? []} selectedId={nav ? nav.id : selectedId}
          onSelect={setSelectedId} previous={nav ? null : result?.previous ?? null} interactive={!nav && mode.kind === 'none'} />
      )}
      {view === 'directions' && !nav && <SnapLayer map={map} snapping={result?.res.snapping ?? []} />}
      <EndpointsLayer map={map} origin={origin} destination={destination} stops={waypoints} />
      <PortsLayer map={map} ports={mapPorts} selectedId={selectedPort?.id ?? null} onClick={onPortClick} />
      {!nav && <PositionLayer map={map} position={position} />}

      {!nav && (
        <>
          {/* Top bar */}
          <header className="pointer-events-none absolute inset-x-3 top-3 z-30 flex items-start gap-2">
            <div className="glass pointer-events-auto flex h-12 items-center rounded-2xl pl-3 pr-1.5">
              <a href="#/" className="flex items-center rounded-lg pr-1" title="VoyageIQ home" aria-label="VoyageIQ home"><Logo compact={isMobile} /></a>
              <span className="mx-2.5 h-5 w-px bg-line" />
              <nav className="flex items-center gap-0.5" aria-label="Planner sections">
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => goView(t.id)}
                    aria-current={activeTab === t.id ? 'page' : undefined}
                    aria-label={t.label}
                    title={t.label}
                    className={`relative flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium transition-colors ${activeTab === t.id ? 'bg-ink/[0.08] text-ink' : 'text-muted hover:bg-ink/[0.04] hover:text-ink'}`}
                  >
                    <t.icon className="h-4 w-4" />
                    <span className="hidden md:inline">{t.label}</span>
                    {t.badge && <span className="tabular rounded-md bg-ink/10 px-1 text-[10px] text-muted">{t.badge}</span>}
                  </button>
                ))}
              </nav>
            </div>
            <div className="pointer-events-auto ml-auto">
              <HealthPill health={health} compact={isMobile} />
            </div>
          </header>

          {/* Left panel (tablet and desktop) */}
          {!isMobile && (
            <aside className="glass fade-in absolute bottom-3 left-3 top-[72px] z-20 flex flex-col overflow-hidden rounded-2xl" style={{ width: LEFT_W }} aria-label="Route planning">
              <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">{panelContent}</div>
            </aside>
          )}

          {/* Results panel (desktop) */}
          {rightPanel && (
            <aside className="glass rise absolute bottom-3 right-3 top-[72px] z-20 flex flex-col overflow-hidden rounded-2xl" style={{ width: RIGHT_W }} aria-label="Route results">
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <h2 className="text-[13px] font-semibold uppercase tracking-[0.14em] text-muted">{result?.kind === 'reroute' ? 'Reroute' : 'Route'}</h2>
                <button type="button" onClick={() => { seq.current++; setLoading(null); setResult(null); setRouteError(null); setSelectedId(null); }}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-faint hover:bg-ink/5 hover:text-ink" aria-label="Close results" title="Close results">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">{results}</div>
            </aside>
          )}

          {/* Bottom sheet (mobile) */}
          {isMobile && (
            <section
              className={`glass absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-3xl transition-[max-height] duration-300 ease-out ${sheetOpen ? 'max-h-[68svh]' : 'max-h-[64px]'}`}
              aria-label="Route planning"
            >
              <button type="button" onClick={() => setSheetOpen(!sheetOpen)} className="flex shrink-0 flex-col items-center gap-1 px-4 pb-2 pt-2.5" aria-expanded={sheetOpen} aria-label={sheetOpen ? 'Collapse panel' : 'Expand panel'}>
                <span className="h-1 w-10 rounded-full bg-ink/20" />
                {!sheetOpen && (
                  <span className="flex w-full items-center justify-between text-[13px] text-ink">
                    <span className="truncate">{selected ? `${selected.distance_nm.toLocaleString(undefined, { maximumFractionDigits: 0 })} nm · ${selected.label}` : mode.kind !== 'none' ? 'Tap the map' : 'Plan a sea route'}</span>
                    <ChevronUp className="h-4 w-4 text-muted" />
                  </span>
                )}
              </button>
              <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin ${sheetOpen ? '' : 'hidden'}`}>{panelContent}</div>
            </section>
          )}

          {mode.kind !== 'none' && (
            <div className="glass rise absolute left-1/2 top-[72px] z-40 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-3 rounded-full py-1.5 pl-4 pr-1.5 text-[13px] text-ink">
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-accent" />
              <span className="truncate">{MODE_HINT[mode.kind]}</span>
              <button type="button" onClick={() => { if (mode.kind.startsWith('zone')) cancelDraft(); else setMode({ kind: 'none' }); if (isMobile) setSheetOpen(true); }}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-ink/10" aria-label="Cancel (Esc)" title="Cancel (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {catalogueError && (
            <div className="glass absolute left-1/2 top-[124px] z-40 -translate-x-1/2 rounded-full px-4 py-2 text-[13px] text-danger">
              Port catalogue unavailable: {catalogueError.message}
            </div>
          )}

          {!isMobile && (
            <div className="pointer-events-none absolute bottom-3 z-10 flex justify-center" style={{ left: LEFT_W + 24, right: controlsRight + 56 }}>
              <div className="pointer-events-auto"><NoticePill /></div>
            </div>
          )}
        </>
      )}

      <MapControls
        map={map}
        basemap={basemap}
        onBasemap={setBasemap}
        projection={projection}
        onProjection={setProjection}
        onRecenter={recenter}
        recenterLabel={recenterLabel}
        className={`absolute z-10 transition-[right] duration-300 ${isMobile ? (nav ? 'top-[150px]' : 'top-[72px]') : nav ? 'bottom-44' : 'bottom-12'}`}
        style={{ right: isMobile || nav ? 12 : controlsRight }}
      />

      <Toaster toasts={toasts} onDismiss={dismissToast} className={`absolute left-1/2 z-50 -translate-x-1/2 ${isMobile ? 'top-[72px]' : 'bottom-14'}`} />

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

      {in3D && !nav && (
        <div className="glass pointer-events-auto absolute left-1/2 top-[72px] z-30 flex w-[min(92vw,560px)] -translate-x-1/2 items-start gap-3 rounded-2xl px-4 py-3 text-xs lg:left-[calc(50%+190px)] lg:w-[min(46vw,560px)]">
          <Box className="mt-0.5 h-4 w-4 shrink-0 text-ocean" />
          <div className="min-w-0 flex-1 leading-relaxed">
            <div className="font-semibold text-ink">3D port view</div>
            <div className="text-muted">
              Satellite: Esri World Imagery · Buildings: OpenStreetMap footprints, heights estimated where not tagged · Terrain: AWS Terrain Tiles.
              A geographic model, not photorealistic 3D. Right-drag or Ctrl + drag to tilt and rotate.
            </div>
          </div>
          <button type="button" onClick={exit3D} className="shrink-0 rounded-lg bg-ocean px-3 py-1.5 font-medium text-white hover:bg-accent-strong">Exit 3D</button>
        </div>
      )}

      {media && <PortMedia port={media.port} tab={media.tab} onTab={(t) => setMedia({ port: media.port, tab: t })} onClose={() => setMedia(null)} onExplore3D={() => explore3D(media.port)} />}
    </div>
  );
}

export default App;
