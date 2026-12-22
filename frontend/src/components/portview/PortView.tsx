import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Crosshair, ExternalLink, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { Port } from '../../types';
import { fetchCommonsPhotos, type CommonsPhoto } from '../../services/commons';
import { fetchMapillaryImages, mapillaryEnabled, type MapillaryImage } from '../../services/mapillary';
import { destinationPoint } from '../../lib/geo';
import { PIN_SVG } from '../maps/layers';

interface Props {
  port: Port;
  provenance: string | null;
  onClose: () => void;
}

const LOOK_STEP_KM = 1.5;

/**
 * "Port View": aerial look-around on Esri World Imagery plus real geotagged photos around the port
 * from Wikimedia Commons, and (optionally) Mapillary street-level imagery when a token is configured.
 */
export const PortView: React.FC<Props> = ({ port, provenance, onClose }) => {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pinsRef = useRef<L.LayerGroup | null>(null);
  const [photos, setPhotos] = useState<CommonsPhoto[] | null>(null);
  const [photoErr, setPhotoErr] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const [mly, setMly] = useState<MapillaryImage[] | null>(null);
  const [mlyErr, setMlyErr] = useState<string | null>(null);
  const [loadedId, setLoadedId] = useState<number | null>(null);

  // Aerial map
  useEffect(() => {
    if (!mapEl.current) return;
    const map = L.map(mapEl.current, { center: [port.lat, port.lon], zoom: 16, minZoom: 3, maxZoom: 19, zoomControl: false });
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: 'Imagery &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    }).addTo(map);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }).addTo(map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.control.scale({ position: 'bottomleft' }).addTo(map);
    L.marker([port.lat, port.lon], {
      icon: L.divIcon({ className: '', html: `<div class="g-pin">${PIN_SVG('#ea4335', '#a50e0e')}</div>`, iconSize: [27, 43], iconAnchor: [13.5, 43] }),
      zIndexOffset: 1000,
    }).bindTooltip(`${port.name} (catalogue position)`).addTo(map);
    pinsRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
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

  // Photo pins on the aerial map
  useEffect(() => {
    const g = pinsRef.current;
    if (!g || !photos) return;
    g.clearLayers();
    photos.forEach((ph, i) => {
      if (ph.lat === null || ph.lon === null) return;
      const active = i === sel;
      const m = L.circleMarker([ph.lat, ph.lon], {
        radius: active ? 10 : 6,
        color: '#fff',
        weight: 2,
        fillColor: active ? '#1a73e8' : '#fbbc04',
        fillOpacity: 1,
      }).bindTooltip(ph.title);
      m.on('click', () => setSel(i));
      g.addLayer(m);
      if (active) m.bringToFront();
    });
  }, [photos, sel]);

  useEffect(() => {
    const ph = photos?.[sel];
    if (ph && ph.lat !== null && ph.lon !== null) mapRef.current?.panTo([ph.lat, ph.lon]);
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
    map.panTo([n.lat, n.lon]);
  };

  const cur = photos?.[sel];
  const btn = 'flex h-8 w-8 items-center justify-center rounded-full bg-white text-gsub shadow hover:text-gtext';

  return (
    <div className="fixed inset-0 z-[1000] flex flex-col bg-[#202124] text-white" role="dialog" aria-label={`Port View: ${port.name}`}>
      {/* Header */}
      <div className="flex h-14 shrink-0 items-center gap-3 px-3">
        <button type="button" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Close Port View (Esc)" title="Close (Esc)">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-medium">{port.name}</div>
          <div className="truncate text-xs text-white/60">Port View · {port.country} · aerial imagery and community photos around the catalogue position</div>
        </div>
        <button type="button" onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Close">
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Aerial look-around */}
        <div className="relative h-[42vh] shrink-0 lg:h-auto lg:flex-[3]">
          <div ref={mapEl} className="absolute inset-0" />
          <div className="absolute left-3 top-3 z-[500] grid grid-cols-3 grid-rows-3 gap-1" aria-label="Look around">
            <span />
            <button type="button" className={btn} onClick={() => look(0)} title={`Look north (${LOOK_STEP_KM} km)`} aria-label="Pan north"><ArrowUp className="h-4 w-4" /></button>
            <span />
            <button type="button" className={btn} onClick={() => look(270)} title={`Look west (${LOOK_STEP_KM} km)`} aria-label="Pan west"><ArrowLeft className="h-4 w-4" /></button>
            <button type="button" className={btn} onClick={() => mapRef.current?.setView([port.lat, port.lon], 16)} title="Back to port" aria-label="Back to port"><Crosshair className="h-4 w-4 text-[#d93025]" /></button>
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
            <div className="shrink-0 space-y-0.5 bg-[#303134] px-4 py-2 text-xs">
              <div className="truncate text-sm font-medium text-white">{cur.title}</div>
              <div className="text-white/70">
                {cur.artist} · {cur.licenseUrl ? <a href={cur.licenseUrl} target="_blank" rel="noopener noreferrer" className="underline">{cur.license}</a> : cur.license}
                {' · '}
                <a href={cur.pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-[#8ab4f8] hover:underline">Wikimedia Commons file page <ExternalLink className="h-3 w-3" /></a>
              </div>
              {cur.lat === null && <div className="text-white/50">This photo has no coordinates, so it is not pinned on the aerial map.</div>}
            </div>
          )}
        </div>
      </div>

      {/* Filmstrip */}
      <div className="shrink-0 border-t border-white/10 bg-[#202124] px-3 py-2">
        {photos && photos.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-thin">
            {photos.map((ph, i) => (
              <button key={ph.pageId} type="button" onClick={() => setSel(i)} title={ph.title}
                className={`h-16 w-24 shrink-0 overflow-hidden rounded-md border-2 ${i === sel ? 'border-[#8ab4f8]' : 'border-transparent opacity-75 hover:opacity-100'}`}>
                <img src={ph.thumbUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-white/60">
          <span>Photos: Wikimedia Commons geosearch (10 km radius){photos ? ` · ${photos.length} found` : ''}. Imagery: Esri World Imagery.</span>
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
