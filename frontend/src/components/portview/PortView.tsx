import React, { useEffect, useRef, useState } from 'react';
import { maplibregl } from '../maps/maplibre';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Crosshair, ExternalLink, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { Port } from '../../types';
import { fetchCommonsPhotos, type CommonsPhoto } from '../../services/commons';
import { fetchMapillaryImages, mapillaryEnabled, type MapillaryImage } from '../../services/mapillary';
import { destinationPoint } from '../../lib/geo';
import { buildStyle } from '../maps/style';
import { EMPTY, type FC, type MapInstance } from '../maps/overlay';

interface Props {
  port: Port;
  provenance: string | null;
  onClose: () => void;
}

const LOOK_STEP_KM = 1.5;

/**
 * "Port View": harbour chart look-around (OpenStreetMap piers, basins, buildings) plus real geotagged photos around the port
 * from Wikimedia Commons, and (optionally) Mapillary street-level imagery when a token is configured.
 */
export const PortView: React.FC<Props> = ({ port, provenance, onClose }) => {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [photos, setPhotos] = useState<CommonsPhoto[] | null>(null);
  const [photoErr, setPhotoErr] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const [mly, setMly] = useState<MapillaryImage[] | null>(null);
  const [mlyErr, setMlyErr] = useState<string | null>(null);
  const [loadedId, setLoadedId] = useState<number | null>(null);

  // Harbour chart
  useEffect(() => {
    if (!mapEl.current) return;
    const map = new maplibregl.Map({
      container: mapEl.current, style: buildStyle('chart', 'mercator'), center: [port.lon, port.lat], zoom: 14, minZoom: 3, maxZoom: 18,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'nautical' }), 'bottom-left');
    const el = document.createElement('div');
    el.className = 'viq-marker viq-marker-dest';
    el.textContent = '⚓';
    el.title = `${port.name} (catalogue position)`;
    new maplibregl.Marker({ element: el }).setLngLat([port.lon, port.lat]).addTo(map);
    map.on('load', () => {
      map.addSource('photos', { type: 'geojson', data: EMPTY });
      map.addLayer({
        id: 'photos', type: 'circle', source: 'photos',
        paint: {
          'circle-radius': ['case', ['get', 'active'], 9, 5.5], 'circle-color': ['case', ['get', 'active'], '#5ed3e6', '#f5c451'],
          'circle-stroke-color': '#03121f', 'circle-stroke-width': 2,
        },
      });
      map.on('click', 'photos', (e) => {
        const i = e.features?.[0]?.properties.i;
        if (i !== undefined) setSel(Number(i));
      });
      map.on('mouseenter', 'photos', () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'photos', () => { map.getCanvas().style.cursor = ''; });
      setMapReady(true);
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, [port.lat, port.lon, port.name]);

  // Commons photos
  useEffect(() => {
    const ctrl = new AbortController();
    setPhotos(null);
    setPhotoErr(null);
    setSel(0);
    fetchCommonsPhotos(port.lat, port.lon, 10000, ctrl.signal)
      .then(setPhotos)
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          setPhotoErr(e instanceof Error ? e.message : String(e));
          setPhotos([]);
        }
      });
    return () => ctrl.abort();
  }, [port.lat, port.lon]);

  // Mapillary (optional)
  useEffect(() => {
    if (!mapillaryEnabled) return;
    const ctrl = new AbortController();
    fetchMapillaryImages(port.lat, port.lon, 0.02, ctrl.signal)
      .then(setMly)
      .catch((e) => !ctrl.signal.aborted && (setMlyErr(e instanceof Error ? e.message : String(e)), setMly([])));
    return () => ctrl.abort();
  }, [port.lat, port.lon]);

  // Photo pins on the harbour chart
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !photos) return;
    const data: FC = {
      type: 'FeatureCollection',
      features: photos.flatMap((ph, i) => (ph.lat === null || ph.lon === null ? [] : [{
        type: 'Feature' as const, properties: { i, active: i === sel }, geometry: { type: 'Point' as const, coordinates: [ph.lon, ph.lat] },
      }])),
    };
    (map.getSource('photos') as maplibregl.GeoJSONSource | undefined)?.setData(data);
  }, [photos, sel, mapReady]);

  useEffect(() => {
    const ph = photos?.[sel];
    if (ph && ph.lat !== null && ph.lon !== null) mapRef.current?.panTo([ph.lon, ph.lat]);
  }, [sel, photos]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (!photos?.length) return;
      if (e.key === 'ArrowRight') setSel((s) => (s + 1) % photos.length);
      if (e.key === 'ArrowLeft') setSel((s) => (s - 1 + photos.length) % photos.length);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose, photos]);

  const look = (brg: number) => {
    const map = mapRef.current;
    if (!map) return;
    const c = map.getCenter();
    const n = destinationPoint({ lon: c.lng, lat: c.lat }, brg, LOOK_STEP_KM);
    map.panTo([n.lon, n.lat]);
  };

  const cur = photos?.[sel];
  const btn = 'flex h-8 w-8 items-center justify-center rounded-full bg-panel text-muted shadow hover:text-ink';

  return (
    <div className="fixed inset-0 z-[1000] flex flex-col bg-raised text-white" role="dialog" aria-label={`Port View: ${port.name}`}>
      {/* Header */}
      <div className="flex h-14 shrink-0 items-center gap-3 px-3">
        <button type="button" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Close Port View (Esc)" title="Close (Esc)">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-medium">{port.name}</div>
          <div className="truncate text-xs text-white/60">Port View · {port.country} · harbour chart and community photos around the catalogue position</div>
        </div>
        <button type="button" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Close">
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Harbour chart look-around */}
        <div className="relative h-[42vh] shrink-0 lg:h-auto lg:flex-[3]">
          <div ref={mapEl} className="absolute inset-0" />
          <div className="absolute left-3 top-3 z-[500] grid grid-cols-3 grid-rows-3 gap-1" aria-label="Look around">
            <span />
            <button type="button" className={btn} onClick={() => look(0)} title={`Look north (${LOOK_STEP_KM} km)`} aria-label="Pan north"><ArrowUp className="h-4 w-4" /></button>
            <span />
            <button type="button" className={btn} onClick={() => look(270)} title={`Look west (${LOOK_STEP_KM} km)`} aria-label="Pan west"><ArrowLeft className="h-4 w-4" /></button>
            <button type="button" className={btn} onClick={() => mapRef.current?.easeTo({ center: [port.lon, port.lat], zoom: 14 })} title="Back to port" aria-label="Back to port"><Crosshair className="h-4 w-4 text-danger" /></button>
            <button type="button" className={btn} onClick={() => look(90)} title={`Look east (${LOOK_STEP_KM} km)`} aria-label="Pan east"><ArrowRight className="h-4 w-4" /></button>
            <span />
            <button type="button" className={btn} onClick={() => look(180)} title={`Look south (${LOOK_STEP_KM} km)`} aria-label="Pan south"><ArrowDown className="h-4 w-4" /></button>
            <span className="flex items-center justify-center text-[10px] font-bold text-white drop-shadow">N↑</span>
          </div>
        </div>

        {/* Photo viewer */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-[2]">
          <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black">
            {photos === null && <Loader2 className="h-8 w-8 animate-spin text-white/60" />}
            {photos && photos.length === 0 && (
              <div className="max-w-sm p-6 text-center text-sm text-white/70">
                <ImageIcon className="mx-auto mb-2 h-8 w-8" />
                {photoErr ? `Could not load photos from Wikimedia Commons: ${photoErr}` : 'Wikimedia Commons has no geotagged photos within 10 km of this port.'}
              </div>
            )}
            {cur && (
              <>
                {loadedId !== cur.pageId && <Loader2 className="absolute h-8 w-8 animate-spin text-white/50" />}
                <img key={cur.pageId} src={cur.thumbUrl} alt={cur.title} onLoad={() => setLoadedId(cur.pageId)} className="max-h-full max-w-full object-contain" />
              </>
            )}
          </div>
          {cur && (
            <div className="shrink-0 space-y-0.5 bg-raised px-4 py-2 text-xs">
              <div className="truncate text-sm font-medium text-white">{cur.title}</div>
              <div className="text-white/70">
                {cur.artist} · {cur.licenseUrl ? <a href={cur.licenseUrl} target="_blank" rel="noopener noreferrer" className="underline">{cur.license}</a> : cur.license}
                {' · '}
                <a href={cur.pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-accent hover:underline">Wikimedia Commons file page <ExternalLink className="h-3 w-3" /></a>
              </div>
              {cur.lat === null && <div className="text-white/50">This photo has no coordinates, so it is not pinned on the harbour chart.</div>}
            </div>
          )}
        </div>
      </div>

      {/* Filmstrip */}
      <div className="shrink-0 border-t border-white/10 bg-raised px-3 py-2">
        {photos && photos.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-thin">
            {photos.map((ph, i) => (
              <button key={ph.pageId} type="button" onClick={() => setSel(i)} title={ph.title}
                className={`h-16 w-24 shrink-0 overflow-hidden rounded-md border-2 ${i === sel ? 'border-accent' : 'border-transparent opacity-75 hover:opacity-100'}`}>
                <img src={ph.thumbUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-white/60">
          <span>Photos: Wikimedia Commons geosearch (10 km radius){photos ? ` · ${photos.length} found` : ''}. Chart: OpenStreetMap via OpenFreeMap.</span>
          {mapillaryEnabled ? (
            <span>{mly === null ? 'Loading Mapillary street-level imagery…' : mlyErr ? `Mapillary: ${mlyErr}` : `${mly.length} Mapillary images nearby`}</span>
          ) : (
            <span className="rounded-full bg-white/10 px-2 py-0.5">360° street-level imagery available with a free Mapillary token (VITE_MAPILLARY_TOKEN)</span>
          )}
        </div>
        {mapillaryEnabled && mly && mly.length > 0 && (
          <div className="mt-2 flex gap-2 overflow-x-auto pb-1 scrollbar-thin">
            {mly.map((m) => (
              <a key={m.id} href={m.viewerUrl} target="_blank" rel="noopener noreferrer" className="relative h-16 w-24 shrink-0 overflow-hidden rounded-md" title={`Open on mapillary.com${m.capturedAt ? ` · ${new Date(m.capturedAt).toLocaleDateString()}` : ''}`}>
                <img src={m.thumbUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                {m.isPano && <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[9px]">360°</span>}
              </a>
            ))}
          </div>
        )}
        {provenance && <p className="mt-1 line-clamp-1 text-[10px] text-white/40" title={provenance}>Port position: {provenance}</p>}
      </div>
    </div>
  );
};
