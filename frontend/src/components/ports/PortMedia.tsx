import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Box, Camera, ExternalLink, Images, Loader2, ShieldCheck, X } from 'lucide-react';
import type { Port } from '../../types';
import { fetchPortPhotos, type CommonsPhoto } from '../../services/commons';
import { fetchMapillaryImages, mapillaryEnabled, type MapillaryImage } from '../../services/mapillary';
import { satelliteSnapshot } from './PortCard';

export type MediaTab = 'photos' | 'street';

interface Props {
  port: Port;
  tab: MediaTab;
  onTab: (t: MediaTab) => void;
  onClose: () => void;
  onExplore3D: () => void;
}

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null);

/** Alternatives offered whenever a kind of imagery is missing: never an unrelated picture. */
function Alternatives({ port, onExplore3D, onPhotos, showPhotos }: { port: Port; onExplore3D: () => void; onPhotos?: () => void; showPhotos: boolean }) {
  return (
    <div className="mx-auto mt-6 w-full max-w-xl">
      <div className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">Available instead</div>
      <div className="mt-3 overflow-hidden rounded-2xl border border-line bg-white">
        <img src={satelliteSnapshot(port.lat, port.lon, 1.4, 760, 300)} alt={`Satellite view around ${port.name}`} className="h-44 w-full object-cover" />
        <div className="px-4 py-2 text-[11px] text-muted">Satellite view · Esri, Maxar, Earthstar Geographics (capture date varies)</div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onExplore3D} className="flex h-9 items-center gap-1.5 rounded-xl bg-ocean px-3.5 text-sm font-medium text-white hover:bg-accent-strong"><Box className="h-4 w-4" /> Explore in 3D</button>
        {showPhotos && onPhotos && <button type="button" onClick={onPhotos} className="flex h-9 items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 text-sm font-medium text-ink hover:bg-mist/60"><Images className="h-4 w-4" /> Photographs</button>}
        {port.website && <a href={port.website} target="_blank" rel="noopener noreferrer" className="flex h-9 items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 text-sm font-medium text-ink hover:bg-mist/60"><ExternalLink className="h-4 w-4" /> Official website</a>}
      </div>
    </div>
  );
}

function Photos({ port, onExplore3D }: { port: Port; onExplore3D: () => void }) {
  const [photos, setPhotos] = useState<CommonsPhoto[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setPhotos(null);
    setErr(null);
    setSel(0);
    fetchPortPhotos(port, 36, ctrl.signal).then(setPhotos).catch((e) => {
      if (!ctrl.signal.aborted) {
        setErr(e instanceof Error ? e.message : String(e));
        setPhotos([]);
      }
    });
    return () => ctrl.abort();
  }, [port]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!photos?.length) return;
      if (e.key === 'ArrowRight') setSel((s) => (s + 1) % photos.length);
      if (e.key === 'ArrowLeft') setSel((s) => (s - 1 + photos.length) % photos.length);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [photos]);

  if (photos === null) return <div className="flex flex-1 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-ocean" /></div>;
  if (!photos.length) {
    return (
      <div className="flex-1 overflow-y-auto p-6 text-center">
        <Images className="mx-auto h-8 w-8 text-sky" />
        <h3 className="mt-3 font-semibold">No verified photographs for this port</h3>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
          {err ? `Wikimedia Commons could not be reached (${err}).` : port.wikidata
            ? 'The port’s Wikidata entry has no image or Commons category. VoyageIQ does not show nearby pictures instead, because they are often of something else (a station, a landmark, a beach).'
            : 'This port is not linked to a Wikidata entry, so there is no photo collection known to belong to it. Nearby pictures are not shown, because they are often of something else.'}
        </p>
        <Alternatives port={port} onExplore3D={onExplore3D} showPhotos={false} />
      </div>
    );
  }
  const cur = photos[Math.min(sel, photos.length - 1)];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-[#0d2636]">
        <img key={cur.pageId} src={cur.thumbUrl} alt={cur.title} className="max-h-full max-w-full object-contain" />
        {photos.length > 1 && (
          <>
            <button type="button" onClick={() => setSel((s) => (s - 1 + photos.length) % photos.length)} className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-ink shadow hover:bg-white" aria-label="Previous photo"><ArrowLeft className="h-5 w-5" /></button>
            <button type="button" onClick={() => setSel((s) => (s + 1) % photos.length)} className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-ink shadow hover:bg-white" aria-label="Next photo"><ArrowRight className="h-5 w-5" /></button>
          </>
        )}
      </div>
      <div className="shrink-0 border-t border-line bg-white px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium text-ink">{cur.title}</span>
          {cur.source === 'entity-image'
            ? <span className={`flex items-center gap-1 rounded-full px-2 py-0.5 ${cur.reviewed ? 'bg-foam/70 text-[#0E4A3A]' : 'bg-mist text-ink'}`}>{cur.reviewed && <ShieldCheck className="h-3.5 w-3.5" />}{cur.reviewed ? 'Reviewed: shows this port' : 'Image of the port’s Wikidata entry'}</span>
            : <span className="rounded-full bg-mist px-2 py-0.5 text-ink">From Commons category “{port.commons_category}” · not individually reviewed</span>}
        </div>
        <div className="mt-1 text-muted">
          {cur.artist} · <a href={cur.licenseUrl ?? cur.pageUrl} target="_blank" rel="noopener noreferrer" className="hover:text-ocean">{cur.license}</a>
          {cur.date ? ` · ${cur.date}` : ''} · <a href={cur.pageUrl} target="_blank" rel="noopener noreferrer" className="hover:text-ocean">Wikimedia Commons</a>
        </div>
        {photos.length > 1 && (
          <div className="scrollbar-thin mt-2 flex gap-1.5 overflow-x-auto pb-1">
            {photos.map((p, i) => (
              <button key={p.pageId} type="button" onClick={() => setSel(i)} className={`h-14 w-20 shrink-0 overflow-hidden rounded-md border-2 ${i === sel ? 'border-ocean' : 'border-transparent opacity-80 hover:opacity-100'}`} aria-label={`Photo ${i + 1}: ${p.title}`}>
                <img src={p.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StreetLevel({ port, onExplore3D, onPhotos }: { port: Port; onExplore3D: () => void; onPhotos: () => void }) {
  const [imgs, setImgs] = useState<MapillaryImage[] | null>(mapillaryEnabled ? null : []);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  useEffect(() => {
    if (!mapillaryEnabled) return;
    const ctrl = new AbortController();
    setImgs(null);
    setErr(null);
    setSel(0);
    fetchMapillaryImages(port.lat, port.lon, 0.015, ctrl.signal).then(setImgs).catch((e) => {
      if (!ctrl.signal.aborted) {
        setErr(e instanceof Error ? e.message : String(e));
        setImgs([]);
      }
    });
    return () => ctrl.abort();
  }, [port]);

  if (imgs === null) {
    return <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted"><Loader2 className="h-7 w-7 animate-spin text-ocean" /> Checking Mapillary coverage near the port…</div>;
  }
  if (!imgs.length) {
    return (
      <div className="flex-1 overflow-y-auto p-6 text-center">
        <Camera className="mx-auto h-8 w-8 text-sky" />
        <h3 className="mt-3 font-semibold">{mapillaryEnabled ? (err ? 'Street-level coverage could not be checked' : 'No street-level imagery near this port') : 'Street-level imagery is not configured'}</h3>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
          {!mapillaryEnabled
            ? 'Street-level views come from Mapillary and need a free client token (VITE_MAPILLARY_TOKEN, see docs/DEPLOYMENT.md). Google Street View is not integrated: it requires a billed Google Maps Platform key.'
            : err
              ? `Mapillary returned an error: ${err}.`
              : 'Mapillary has no images within about 1.5 km of the port position. Port areas are often closed to the public, so ground-level coverage is rare.'}
        </p>
        <Alternatives port={port} onExplore3D={onExplore3D} onPhotos={onPhotos} showPhotos={!!(port.image || port.commons_category)} />
      </div>
    );
  }
  const cur = imgs[Math.min(sel, imgs.length - 1)];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <iframe key={cur.id} src={cur.embedUrl} title={`Mapillary street-level image near ${port.name}`} className="min-h-0 w-full flex-1 border-0 bg-[#0d2636]" allow="fullscreen" />
      <div className="shrink-0 border-t border-line bg-white px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium">{cur.isPano ? '360° panorama' : 'Street-level photo'} · {Math.round(cur.distanceM).toLocaleString()} m from the port position</span>
          {cur.capturedAt && <span className="text-muted">Captured {fmtDate(cur.capturedAt)}</span>}
          <a href={cur.viewerUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-ocean hover:underline">Open on Mapillary <ExternalLink className="h-3 w-3" /></a>
        </div>
        <div className="mt-1 text-muted">© {cur.creator ?? 'Mapillary contributor'}, Mapillary (CC BY-SA 4.0) · drag to look around, arrows in the viewer move to connected images</div>
        {imgs.length > 1 && (
          <div className="scrollbar-thin mt-2 flex gap-1.5 overflow-x-auto pb-1">
            {imgs.slice(0, 30).map((m, i) => (
              <button key={m.id} type="button" onClick={() => setSel(i)} className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-md border-2 ${i === sel ? 'border-ocean' : 'border-transparent opacity-80 hover:opacity-100'}`} aria-label={`Nearby image ${i + 1}, ${Math.round(m.distanceM)} m away`}>
                <img src={m.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                {m.isPano && <span className="absolute left-0.5 top-0.5 rounded bg-black/60 px-1 text-[9px] text-white">360°</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Photos and street-level imagery of a port, full screen on phones, a large dialog elsewhere. */
export const PortMedia: React.FC<Props> = ({ port, tab, onTab, onClose, onExplore3D }) => {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[1000] flex items-stretch justify-center bg-ink/40 backdrop-blur-sm sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={`${port.name}: ${tab === 'photos' ? 'photographs' : 'street-level imagery'}`} onClick={onClose}>
      <div className="flex h-full w-full max-w-5xl flex-col overflow-hidden bg-abyss shadow-2xl sm:h-[min(86svh,760px)] sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center gap-3 border-b border-line bg-white px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">{port.name}</div>
            <div className="truncate text-xs text-muted">{port.country} · {port.lat.toFixed(4)}°, {port.lon.toFixed(4)}°</div>
          </div>
          <div className="flex rounded-xl bg-mist/70 p-1 text-sm" role="tablist">
            {([['photos', 'Photographs', Images], ['street', 'Street-level', Camera]] as const).map(([id, label, Icon]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => onTab(id)} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 ${tab === id ? 'bg-white font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'}`}>
                <Icon className="h-4 w-4" /> <span className="max-sm:hidden">{label}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-mist hover:text-ink" aria-label="Close (Esc)"><X className="h-5 w-5" /></button>
        </div>
        {tab === 'photos'
          ? <Photos port={port} onExplore3D={onExplore3D} />
          : <StreetLevel port={port} onExplore3D={onExplore3D} onPhotos={() => onTab('photos')} />}
      </div>
    </div>
  );
};
