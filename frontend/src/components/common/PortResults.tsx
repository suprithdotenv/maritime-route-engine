import React from 'react';
import { Loader2, MapPin, MousePointerClick } from 'lucide-react';
import type { Port } from '../../types';
import type { ApiError } from '../../services/api';

interface Props {
  query: string;
  results: Port[];
  loading: boolean;
  error: ApiError | null;
  onPick: (p: Port) => void;
  onChooseOnMap?: () => void;
}

/** Dropdown list of port search results (GET /api/v1/ports?q=). */
export const PortResults: React.FC<Props> = ({ query, results, loading, error, onPick, onChooseOnMap }) => (
  <div className="max-h-80 overflow-y-auto py-1 scrollbar-thin">
    {onChooseOnMap && (
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onChooseOnMap} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-gtext hover:bg-[#f1f3f4]">
        <MousePointerClick className="h-5 w-5 text-gsub" /> Choose on map
      </button>
    )}
    {loading && results.length === 0 && (
      <div className="flex items-center gap-2 px-4 py-3 text-sm text-gsub"><Loader2 className="h-4 w-4 animate-spin" /> Searching ports…</div>
    )}
    {error && <div className="px-4 py-3 text-sm text-red-700">{error.code}: {error.message}</div>}
    {!loading && !error && results.length === 0 && (
      <div className="px-4 py-3 text-sm text-gsub">No ports match “{query}” in the catalogue.</div>
    )}
    {results.map((p) => (
      <button
        key={p.id}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onPick(p)}
        className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#f1f3f4]"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#f1f3f4]"><MapPin className="h-4 w-4 text-gsub" /></span>
        <span className="min-w-0">
          <span className="block truncate text-sm text-gtext">{p.name}</span>
          <span className="block truncate text-xs text-gsub">{p.country} · {p.region}</span>
        </span>
      </button>
    ))}
  </div>
);
