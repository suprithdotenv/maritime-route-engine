import React, { useEffect, useState } from 'react';
import { CornerUpRight, Eye, Flag, Globe2, MapPin, Navigation, X } from 'lucide-react';
import type { Port } from '../../types';
import { fetchCommonsPhotos, type CommonsPhoto } from '../../services/commons';
import { fmtCoord } from '../../lib/geo';

interface Props {
  port: Port;
  provenance: string | null;
  catalogueVersion: string | null;
  onClose: () => void;
  onDirectionsTo: () => void;
  onDirectionsFrom: () => void;
  onPortView: () => void;
}

const Action: React.FC<{ icon: React.ReactNode; label: string; primary?: boolean; onClick: () => void }> = ({ icon, label, primary, onClick }) => (
  <button type="button" onClick={onClick} className="group flex w-20 flex-col items-center gap-1.5">
    <span className={`flex h-10 w-10 items-center justify-center rounded-full border ${primary ? 'border-accent bg-accent text-abyss group-hover:bg-accent-strong' : 'border-line bg-panel text-accent group-hover:bg-white/[0.06]'}`}>{icon}</span>
    <span className="text-center text-[12px] leading-tight text-accent">{label}</span>
  </button>
);

/** Google-style place card for a catalogue port. The hero image is the nearest Commons photo, credited. */
export const PlaceCard: React.FC<Props> = ({ port, provenance, catalogueVersion, onClose, onDirectionsTo, onDirectionsFrom, onPortView }) => {
  const [hero, setHero] = useState<CommonsPhoto | null | undefined>(undefined);
  useEffect(() => {
    const ctrl = new AbortController();
    setHero(undefined);
    fetchCommonsPhotos(port.lat, port.lon, 10000, ctrl.signal)
      .then((ps) => setHero(ps.find((p) => p.width >= p.height) ?? ps[0] ?? null))
      .catch(() => !ctrl.signal.aborted && setHero(null));
    return () => ctrl.abort();
  }, [port.id, port.lat, port.lon]);

  return (
    <div className="pb-6">
      <div className="relative h-48 w-full bg-white/10 sm:h-60">
        {hero === undefined && <div className="skeleton h-full w-full rounded-none" />}
        {hero && (
          <button type="button" onClick={onPortView} className="h-full w-full" title="Open Port View">
            <img src={hero.thumbUrl} alt={hero.title} className="h-full w-full object-cover" />
          </button>
        )}
        {hero === null && <div className="flex h-full items-center justify-center text-sm text-muted">No nearby Commons photo</div>}
        {hero && (
          <a href={hero.pageUrl} target="_blank" rel="noopener noreferrer" className="absolute bottom-1 right-1 max-w-[90%] truncate rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white">
            {hero.artist} · {hero.license} · Wikimedia Commons
          </a>
        )}
        <button type="button" onClick={onClose} className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-muted shadow hover:text-ink" aria-label="Close">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="px-6 pt-4">
        <h2 className="text-[22px] font-normal leading-tight text-ink">{port.name}</h2>
        <p className="mt-1 text-sm text-muted">Port · {port.country}</p>
      </div>

      <div className="mt-4 flex justify-around border-b border-line px-4 pb-4">
        <Action primary icon={<CornerUpRight className="h-5 w-5" />} label="Directions to here" onClick={onDirectionsTo} />
        <Action icon={<Navigation className="h-5 w-5" />} label="Directions from here" onClick={onDirectionsFrom} />
        <Action icon={<Eye className="h-5 w-5" />} label="Port View" onClick={onPortView} />
      </div>

      <ul className="divide-y divide-line text-sm text-ink">
        <li className="flex items-center gap-5 px-6 py-3"><Flag className="h-5 w-5 shrink-0 text-accent" />{port.country}</li>
        <li className="flex items-center gap-5 px-6 py-3"><Globe2 className="h-5 w-5 shrink-0 text-accent" />{port.region}</li>
        <li className="flex items-center gap-5 px-6 py-3"><MapPin className="h-5 w-5 shrink-0 text-accent" />{fmtCoord(port)}</li>
        {port.notes && <li className="px-6 py-3 pl-16 text-muted">{port.notes}</li>}
      </ul>

      {provenance && (
        <p className="mx-6 mt-3 rounded-lg bg-white/[0.03] p-3 text-[11px] leading-snug text-muted">
          <span className="font-medium text-ink">Catalogue {catalogueVersion}:</span> {provenance}
        </p>
      )}
    </div>
  );
};
