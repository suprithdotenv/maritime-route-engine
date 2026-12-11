import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Loader2, MapPin, Search } from 'lucide-react';
import type { Endpoint, Port } from '../types';
import { ApiError, listPorts, toApiError } from '../services/api';
import { fmtCoord } from '../lib/geo';

interface Props {
  label: string;
  accent: 'emerald' | 'rose';
  value: Endpoint | null;
  onChange: (e: Endpoint) => void;
  picking: boolean;
  onTogglePick: () => void;
}

/** Origin/destination selector backed by GET /api/v1/ports?q=, plus "pick on map". */
export const PortPicker: React.FC<Props> = ({ label, accent, value, onChange, picking, onTogglePick }) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Port[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await listPorts(query, 25, ctrl.signal);
        setResults(res.ports);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setError(toApiError(e));
        setResults([]);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, open]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const dot = accent === 'emerald' ? 'bg-emerald-500' : 'bg-rose-500';

  return (
    <div className="space-y-1.5" ref={boxRef}>
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          <span className={`h-2 w-2 rounded-full ${dot}`} />
          {label}
        </span>
        <button
          type="button"
          onClick={onTogglePick}
          className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${
            picking ? 'bg-cyan-600 text-white' : 'text-cyan-400 hover:bg-slate-800'
          }`}
          title="Click on the map to set custom coordinates"
        >
          <Crosshair className="h-3 w-3" />
          {picking ? 'Click the map…' : 'Pick on map'}
        </button>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-500" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
          placeholder="Search ports by name, country, region…"
          className="w-full rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-7 pr-7 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
          aria-label={`${label} port search`}
        />
        {loading && <Loader2 className="absolute right-2 top-2 h-3.5 w-3.5 animate-spin text-slate-500" />}
        {open && (
          <div className="absolute z-40 mt-1 max-h-64 w-full overflow-auto rounded-md border border-slate-700 bg-slate-900 shadow-2xl">
            {error && <div className="p-2 text-[11px] text-rose-300">{error.code}: {error.message}</div>}
            {!error && !loading && results.length === 0 && (
              <div className="p-2 text-[11px] text-slate-400">No ports match “{query}”.</div>
            )}
            {results.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  onChange({ lon: p.lon, lat: p.lat, label: p.name, portId: p.id });
                  setOpen(false);
                  setQuery('');
                }}
                className="flex w-full items-start justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-slate-800"
              >
                <span>
                  <span className="text-slate-100">{p.name}</span>
                  <span className="text-slate-400"> · {p.country}</span>
                  {p.notes && <span className="block text-[10px] text-slate-500">{p.notes}</span>}
                </span>
                <span className="shrink-0 text-[10px] text-slate-500">{p.region}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 rounded-md bg-slate-950/60 px-2 py-1 text-[11px] text-slate-300">
        <MapPin className="h-3 w-3 shrink-0 text-slate-500" />
        {value ? (
          <span className="truncate">
            <span className="font-medium text-slate-100">{value.label}</span>
            <span className="text-slate-500"> · {fmtCoord(value)}</span>
          </span>
        ) : (
          <span className="text-slate-500">Not set — search a port or pick on the map</span>
        )}
      </div>
    </div>
  );
};
