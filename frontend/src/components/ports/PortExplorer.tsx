import React, { useEffect, useMemo, useState } from 'react';
import { Anchor, Loader2, Search, X } from 'lucide-react';
import type { Port, PortCategory } from '../../types';
import { searchPorts, toApiError, type PortIndexEntry } from '../../services/api';
import { CATEGORIES, CATEGORY_COLOR, CATEGORY_LABEL } from '../../lib/ports';

export interface PortFilter {
  category: PortCategory | '';
  region: string;
  country: string;
}
export const NO_FILTER: PortFilter = { category: '', region: '', country: '' };

/** Applies the explorer's filters to the map index (the map shows exactly what the list can find). */
export const applyPortFilter = (ports: PortIndexEntry[], f: PortFilter) =>
  ports.filter((p) => (!f.category || p.category === f.category) && (!f.region || p.region === f.region) && (!f.country || p.country === f.country));

interface Props {
  index: PortIndexEntry[];
  filter: PortFilter;
  onFilter: (f: PortFilter) => void;
  onOpen: (id: string) => void;
  onZoomTo: (ports: PortIndexEntry[]) => void;
  selectedId: string | null;
}

const SIZE_ORDER: Record<string, number> = { Large: 0, Medium: 1, Small: 2, 'Very Small': 3 };

/** Port explorer: search the World Port Index catalogue by name, alternative name, country or UN/LOCODE, with filters. */
export const PortExplorer: React.FC<Props> = ({ index, filter, onFilter, onOpen, onZoomTo, selectedId }) => {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Port[] | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const regions = useMemo(() => [...new Set(index.map((p) => p.region))].filter((r) => r && r !== 'Unknown').sort(), [index]);
  const countries = useMemo(() => [...new Set(index.map((p) => p.country))].sort((a, b) => a.localeCompare(b)), [index]);
  const filtered = useMemo(() => applyPortFilter(index, filter), [index, filter]);
  const browsing = !q.trim();

  useEffect(() => {
    if (browsing) {
      setResults(null);
      setTotal(null);
      setError(null);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const r = await searchPorts({ q: q.trim(), category: filter.category, region: filter.region, country: filter.country, limit: 60 }, ctrl.signal);
        setResults(r.ports);
        setTotal(r.total ?? r.ports.length);
      } catch (e) {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setError(toApiError(e).message);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, filter, browsing]);

  // Browsing (no query): the largest harbours that match the filters.
  const browseList = useMemo(() => [...filtered].sort((a, b) => (SIZE_ORDER[a.harbor_size ?? ''] ?? 4) - (SIZE_ORDER[b.harbor_size ?? ''] ?? 4) || a.name.localeCompare(b.name)).slice(0, 60), [filtered]);
  const list: { id: string; name: string; country: string; category?: string | null; size?: string | null }[] = browsing
    ? browseList.map((p) => ({ id: p.id, name: p.name, country: p.country, category: p.category, size: p.harbor_size }))
    : (results ?? []).map((p) => ({ id: p.id, name: p.name, country: p.country, category: p.category, size: p.harbor_size }));
  const setF = (patch: Partial<PortFilter>) => onFilter({ ...filter, ...patch });
  const active = filter.category || filter.region || filter.country;

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-3 border-b border-line px-5 pb-4 pt-5">
        <div className="flex items-center gap-2">
          <Anchor className="h-5 w-5 text-ocean" />
          <h2 className="text-[17px] font-semibold">Port explorer</h2>
          <span className="ml-auto text-xs text-muted">{index.length ? `${index.length.toLocaleString()} ports` : ''}</span>
        </div>
        <label className="relative block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} className="field pl-9 pr-9" placeholder="Port name, country or UN/LOCODE" aria-label="Search ports" />
          {q && <button type="button" onClick={() => setQ('')} className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-faint hover:bg-ink/5 hover:text-ink" aria-label="Clear search"><X className="h-4 w-4" /></button>}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <select value={filter.country} onChange={(e) => {
            const country = e.target.value;
            setF({ country });
            if (country) onZoomTo(index.filter((p) => p.country === country));
          }} className="field h-9 px-2 text-[13px]" aria-label="Filter by country">
            <option value="">All countries</option>
            {countries.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select value={filter.region} onChange={(e) => setF({ region: e.target.value })} className="field h-9 px-2 text-[13px]" aria-label="Filter by ocean region">
            <option value="">All ocean regions</option>
            {regions.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by port type">
          {CATEGORIES.map((c) => {
            const on = filter.category === c;
            return (
              <button key={c} type="button" aria-pressed={on} onClick={() => setF({ category: on ? '' : c })}
                className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${on ? 'border-ocean bg-mist text-ink' : 'border-line bg-white text-muted hover:text-ink'}`}>
                <span className="h-2 w-2 rounded-full" style={{ background: CATEGORY_COLOR[c] }} /> {CATEGORY_LABEL[c]}
              </button>
            );
          })}
        </div>
        {active && (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted">{filtered.length.toLocaleString()} ports match the filters (shown on the map)</span>
            <span className="flex shrink-0 gap-2">
              {filtered.length > 0 && <button type="button" onClick={() => onZoomTo(filtered)} className="font-medium text-ocean hover:underline">Zoom to</button>}
              <button type="button" onClick={() => onFilter(NO_FILTER)} className="font-medium text-ocean hover:underline">Clear</button>
            </span>
          </div>
        )}
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div className="flex items-center justify-between px-5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-faint">
          <span>{browsing ? (active ? 'Largest matching harbours' : 'Largest harbours') : `Results${total !== null ? ` · ${total.toLocaleString()}` : ''}`}</span>
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        </div>
        {error && <p className="px-5 py-3 text-sm text-danger">Search failed: {error}</p>}
        {!browsing && results && !results.length && !loading && <p className="px-5 py-3 text-sm text-muted">No catalogue port matches “{q}”{active ? ' with these filters' : ''}.</p>}
        <ul>
          {list.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onOpen(p.id)} className={`flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors hover:bg-mist/50 ${p.id === selectedId ? 'bg-mist/70' : ''}`}>
                <span className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white" style={{ background: CATEGORY_COLOR[(p.category ?? 'seaport') as PortCategory] }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block truncate text-xs text-muted">{p.country}{p.size ? ` · ${p.size} harbour` : ''}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="px-5 pb-5 pt-3 text-[11px] leading-relaxed text-faint">
          Ports: NGA World Port Index (public domain) cross-checked against Wikidata. Types come from the WPI’s recorded harbour
          use and facilities; railway stations, city centres and other places named “port” are not in the catalogue.
        </p>
      </div>
    </div>
  );
};
