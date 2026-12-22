import React, { useEffect, useState } from 'react';
import {
  Box, Camera, CornerUpRight, ExternalLink, Flag, Globe2, Hash, Images, LocateFixed, MapPin, Navigation, ShieldCheck, Ship, X,
} from 'lucide-react';
import type { Port } from '../../types';
import { fetchPortPhotos, type CommonsPhoto } from '../../services/commons';
import { fmtCoord } from '../../lib/geo';
import { CATEGORY_COLOR, CATEGORY_HINT, categoryLabel } from '../../lib/ports';
import type { PortCategory } from '../../types';

interface Props {
  port: Port;
  in3D: boolean;
  onClose: () => void;
  onUseOrigin: () => void;
  onUseDestination: () => void;
  onShowOnMap: () => void;
  onExplore3D: () => void;
  onStreetLevel: () => void;
  onPhotos: () => void;
}

/** Esri World Imagery snapshot around a point (the fallback picture when no reviewed photo exists). */
export const satelliteSnapshot = (lat: number, lon: number, halfKm = 1.6, w = 760, h = 400) => {
  const dLat = halfKm / 111 * (h / w);
  const dLon = halfKm / (111 * Math.cos((lat * Math.PI) / 180));
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(6)).join(',');
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=${bbox}&bboxSR=4326&imageSR=3857&size=${w},${h}&format=jpg&f=image`;
};

const Action: React.FC<{ icon: React.ReactNode; label: string; primary?: boolean; active?: boolean; onClick: () => void }> = ({ icon, label, primary, active, onClick }) => (
  <button type="button" onClick={onClick} className="group flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-1 py-1.5 transition-colors hover:bg-mist/60">
    <span className={`flex h-10 w-10 items-center justify-center rounded-full border transition-colors ${primary ? 'border-ocean bg-ocean text-white group-hover:bg-accent-strong' : active ? 'border-ocean bg-mist text-ocean' : 'border-line bg-white text-ocean'}`}>{icon}</span>
    <span className="text-center text-[11.5px] leading-tight text-ink">{label}</span>
  </button>
);

const Row: React.FC<{ icon: React.ReactNode; children: React.ReactNode; sub?: React.ReactNode }> = ({ icon, children, sub }) => (
  <li className="flex gap-4 px-5 py-3">
    <span className="mt-0.5 shrink-0 text-ocean">{icon}</span>
    <div className="min-w-0">
      <div className="break-words">{children}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  </li>
);

/** Port information panel: identity, verified data from the catalogue, imagery entry points and planner actions. */
export const PortCard: React.FC<Props> = ({ port, in3D, onClose, onUseOrigin, onUseDestination, onShowOnMap, onExplore3D, onStreetLevel, onPhotos }) => {
  const [hero, setHero] = useState<CommonsPhoto | null | undefined>(port.image ? undefined : null);
  const [photoCount, setPhotoCount] = useState<number | null>(null);
  const [satFailed, setSatFailed] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    setHero(port.image ? undefined : null);
    setPhotoCount(null);
    setSatFailed(false);
    if (!port.image && !port.commons_category) {
      setPhotoCount(0);
      return () => ctrl.abort();
    }
    fetchPortPhotos(port, 24, ctrl.signal)
      .then((ps) => {
        setHero(ps.find((p) => p.source === 'entity-image') ?? null);
        setPhotoCount(ps.length);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setHero(null);
          setPhotoCount(0);
        }
      });
    return () => ctrl.abort();
  }, [port]);

  const cat = (port.category ?? 'seaport') as PortCategory;
  const verifiedPos = port.position_source === 'verified on satellite imagery';

  return (
    <div className="pb-6">
      <div className="relative h-48 w-full overflow-hidden bg-mist sm:h-56">
        {hero === undefined && <div className="skeleton h-full w-full rounded-none" />}
        {hero ? (
          <button type="button" onClick={onPhotos} className="h-full w-full" title="View photographs">
            <img src={hero.thumbUrl} alt={hero.title} className="h-full w-full object-cover" />
          </button>
        ) : hero === null && !satFailed ? (
          <img src={satelliteSnapshot(port.lat, port.lon)} alt={`Satellite view around ${port.name}`} className="h-full w-full object-cover" onError={() => setSatFailed(true)} />
        ) : hero === null ? (
          <div className="flex h-full items-center justify-center text-sm text-muted">No image available</div>
        ) : null}
        {hero && (
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-black/60 to-transparent px-3 pb-2 pt-8 text-[10.5px] text-white">
            <span className="flex items-center gap-1">
              {hero.reviewed ? <><ShieldCheck className="h-3.5 w-3.5" /> Photo reviewed for this port</> : 'Wikidata image of this port · not individually reviewed'}
            </span>
            <a href={hero.pageUrl} target="_blank" rel="noopener noreferrer" className="max-w-[55%] truncate underline-offset-2 hover:underline" title={`${hero.artist} · ${hero.license}`}>
              {hero.artist} · {hero.license}
            </a>
          </div>
        )}
        {hero === null && !satFailed && (
          <div className="absolute bottom-2 left-2 rounded-md bg-white/85 px-2 py-1 text-[10.5px] text-ink backdrop-blur">
            Satellite view · Esri World Imagery (date varies) · no verified photograph
          </div>
        )}
        <button type="button" onClick={onClose} className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-muted shadow hover:text-ink" aria-label="Close port panel">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="px-5 pt-4">
        <div className="flex items-center gap-2 text-xs font-medium" style={{ color: CATEGORY_COLOR[cat] }}>
          <span className="h-2 w-2 rounded-full" style={{ background: CATEGORY_COLOR[cat] }} /> {categoryLabel(cat)}
          {port.harbor_size && <span className="text-muted">· {port.harbor_size} harbour</span>}
        </div>
        <h2 className="mt-1 text-[22px] font-semibold leading-tight tracking-tight">{port.name}</h2>
        <p className="mt-0.5 text-sm text-muted">{port.country}{port.sea ? ` · ${port.sea}` : ''}</p>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-1 border-b border-line px-3 pb-4">
        <Action primary icon={<CornerUpRight className="h-5 w-5" />} label="Use as destination" onClick={onUseDestination} />
        <Action icon={<Navigation className="h-5 w-5" />} label="Use as origin" onClick={onUseOrigin} />
        <Action icon={<LocateFixed className="h-5 w-5" />} label="Show on map" onClick={onShowOnMap} />
        <Action icon={<Box className="h-5 w-5" />} label={in3D ? 'Exit 3D' : 'Explore in 3D'} active={in3D} onClick={onExplore3D} />
        <Action icon={<Camera className="h-5 w-5" />} label="Street-level view" onClick={onStreetLevel} />
        <Action icon={<Images className="h-5 w-5" />} label={photoCount ? `Photos (${photoCount})` : 'Photos'} onClick={onPhotos} />
      </div>

      <ul className="divide-y divide-line text-sm">
        <Row icon={<MapPin className="h-[18px] w-[18px]" />} sub={verifiedPos ? 'Position checked on satellite imagery' : 'World Port Index harbour position (about 1–2 km precision)'}>
          <span className="tabular">{fmtCoord(port)}</span>
        </Row>
        <Row icon={<Flag className="h-[18px] w-[18px]" />} sub={port.unlocode ? `UN/LOCODE ${port.unlocode}` : undefined}>{port.country}</Row>
        <Row icon={<Globe2 className="h-[18px] w-[18px]" />}>{[port.sea, port.region].filter(Boolean).join(' · ')}</Row>
        <Row icon={<Ship className="h-[18px] w-[18px]" />} sub={CATEGORY_HINT[cat]}>
          {categoryLabel(cat)}{port.harbor_type ? ` · ${port.harbor_type}` : ''}
        </Row>
        {port.also_known_as?.length ? (
          <Row icon={<Hash className="h-[18px] w-[18px]" />} sub="Also known as">{port.also_known_as.join(' · ')}</Row>
        ) : null}
        {port.website && (
          <Row icon={<ExternalLink className="h-[18px] w-[18px]" />} sub="Official website (from Wikidata)">
            <a href={port.website} target="_blank" rel="noopener noreferrer" className="text-ocean hover:underline">{port.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a>
          </Row>
        )}
      </ul>

      {port.notes && <p className="mx-5 mt-3 rounded-xl bg-mist/60 p-3 text-xs leading-relaxed text-ink">{port.notes}</p>}

      <p className="mx-5 mt-3 text-[11px] leading-relaxed text-faint">
        Source: NGA World Port Index{port.wpi_number ? ` no. ${port.wpi_number}` : ''}
        {port.wikidata && <> · <a href={`https://www.wikidata.org/wiki/${port.wikidata}`} target="_blank" rel="noopener noreferrer" className="hover:text-ocean">Wikidata {port.wikidata}</a></>}.
        Terminal capacity, traffic and live vessel positions are not shown: the catalogue holds no verified figures for them.
      </p>
    </div>
  );
};
