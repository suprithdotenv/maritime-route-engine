import React, { useId, useMemo, useState } from 'react';
import { Anchor, Crosshair, Loader2, MapPin, MousePointerClick, X } from 'lucide-react';
import type { Endpoint } from '../../../types';
import { usePortSearch } from '../../../hooks/usePortSearch';
import { usePlaceSearch } from '../../../hooks/usePlaceSearch';
import { geocoderEnabled, parseCoordinates } from '../../../services/geocode';
import { fmtCoord } from '../../../lib/geo';

interface Props {
  value: Endpoint | null;
  placeholder: string;
  label: string;
  onChange: (e: Endpoint) => void;
  onClear?: () => void;
  onChooseOnMap: () => void;
  picking: boolean;
  autoFocus?: boolean;
  marker: React.ReactNode;
  invalid?: string | null;
}

interface Option {
  key: string;
  group: 'Coordinates' | 'Catalogue ports' | 'Places · OpenStreetMap' | 'Map';
  title: string;
  detail: string;
  icon: React.ReactNode;
  pick: () => void;
}

/**
 * One route endpoint: catalogue ports (GET /api/v1/ports?q=), OpenStreetMap places (optional geocoder),
 * typed coordinates ("51.95, 4.05" or "51.95N 4.05E"), or a point chosen on the map.
 */
export const PortField: React.FC<Props> = ({ value, placeholder, label, onChange, onClear, onChooseOnMap, picking, autoFocus, marker, invalid }) => {
  const [focused, setFocused] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const { results, loading, error } = usePortSearch(query, focused, 5);
  const { places, loading: placesLoading, error: placesError } = usePlaceSearch(query, focused);
  const coords = useMemo(() => parseCoordinates(query), [query]);

  const done = (e: Endpoint) => {
    onChange(e);
    (document.activeElement as HTMLElement | null)?.blur();
  };

  const options: Option[] = [
    ...(coords ? [{
      key: 'coords', group: 'Coordinates' as const, title: fmtCoord(coords), detail: 'Use these coordinates',
      icon: <Crosshair className="h-4 w-4" />, pick: () => done({ ...coords, label: 'Coordinates' }),
    }] : []),
    ...results.map((p) => ({
      key: `port:${p.id}`, group: 'Catalogue ports' as const, title: p.name, detail: `${p.country} · ${p.region}`,
      icon: <Anchor className="h-4 w-4" />, pick: () => done({ lon: p.lon, lat: p.lat, label: p.name, portId: p.id }),
    })),
    ...(coords ? [] : places.map((pl) => ({
      key: `place:${pl.id}`, group: 'Places · OpenStreetMap' as const, title: pl.name, detail: pl.detail,
      icon: <MapPin className="h-4 w-4" />, pick: () => done({ lon: pl.lon, lat: pl.lat, label: pl.name }),
    }))),
    {
      key: 'map', group: 'Map' as const, title: 'Choose on map', detail: 'Click a point in the water',
      icon: <MousePointerClick className="h-4 w-4" />, pick: () => {
        onChooseOnMap();
        (document.activeElement as HTMLElement | null)?.blur();
      },
    },
  ];
  const sel = Math.min(active, options.length - 1);

  const display = focused ? query : picking ? 'Click on the map…' : value ? value.label : '';
  const sub = !focused && value && !picking ? (value.portId ? 'Catalogue port' : fmtCoord(value)) : null;

  return (
    <div className="relative">
      <label className="sr-only" htmlFor={`${listId}-input`}>{label}</label>
      <div
        className={`flex items-center gap-2.5 rounded-xl border px-2.5 transition-colors ${
          invalid ? 'border-danger/60' : picking ? 'border-accent bg-accent/10' : focused ? 'border-accent bg-abyss/70 ring-[3px] ring-accent/15' : 'border-line bg-abyss/50 hover:border-[#2a4462]'
        }`}
      >
        <span className="flex w-6 shrink-0 justify-center">{marker}</span>
        <div className="min-w-0 flex-1 py-1.5">
          <input
            id={`${listId}-input`}
            value={display}
            autoFocus={autoFocus}
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded={focused}
            aria-controls={listId}
            aria-activedescendant={focused ? `${listId}-${sel}` : undefined}
            aria-invalid={!!invalid}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onFocus={() => {
              setFocused(true);
              setQuery('');
              setActive(0);
            }}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, options.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (query.trim() || sel === options.length - 1) options[sel]?.pick();
              } else if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
            }}
            placeholder={placeholder}
            className="w-full bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
          />
          {sub && <div className="truncate font-mono text-[10.5px] text-faint">{sub}</div>}
        </div>
        {value && onClear && !focused && !picking && (
          <button type="button" onClick={onClear} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-white/5 hover:text-ink" aria-label={`Clear ${label.toLowerCase()}`}>
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {invalid && <p className="mt-1 pl-1 text-xs text-danger">{invalid}</p>}

      {focused && (
        <div id={listId} role="listbox" className="fade-in absolute inset-x-0 top-[calc(100%+6px)] z-30 max-h-[340px] overflow-y-auto rounded-xl border border-line bg-panel py-1.5 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.8)] scrollbar-thin">
          {options.map((o, i) => (
            <React.Fragment key={o.key}>
              {(i === 0 || options[i - 1].group !== o.group) && o.group !== 'Map' && (
                <div className="px-3.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-faint">{o.group}</div>
              )}
              {o.group === 'Map' && <div className="mx-3 my-1.5 h-px bg-line" />}
              <button
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={i === sel}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={o.pick}
                className={`flex w-full items-center gap-3 px-3.5 py-2 text-left ${i === sel ? 'bg-white/[0.06]' : ''}`}
              >
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${o.group === 'Catalogue ports' ? 'bg-accent/10 text-accent' : 'bg-white/5 text-muted'}`}>{o.icon}</span>
                <span className="min-w-0">
                  <span className="block truncate text-sm text-ink">{o.title}</span>
                  <span className="block truncate text-xs text-muted">{o.detail}</span>
                </span>
              </button>
            </React.Fragment>
          ))}
          {(loading || placesLoading) && (
            <div className="flex items-center gap-2 px-3.5 py-2 text-xs text-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…</div>
          )}
          {error && <div className="px-3.5 py-2 text-xs text-danger">Port search failed: {error.message}</div>}
          {placesError && <div className="px-3.5 py-2 text-xs text-warn">{placesError}</div>}
          {!query.trim() && (
            <div className="px-3.5 pb-1 pt-2 text-[11px] text-faint">
              Type a port{geocoderEnabled ? ', place' : ''} or coordinates such as <span className="font-mono">51.95, 4.05</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
