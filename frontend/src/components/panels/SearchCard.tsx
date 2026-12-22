import React, { useEffect, useRef, useState } from 'react';
import { CornerUpRight, Menu, Search, Ship, ShieldBan, X, Info } from 'lucide-react';
import type { Port } from '../../types';
import { usePortSearch } from '../../hooks/usePortSearch';
import { PortResults } from '../common/PortResults';

interface Props {
  selectedPort: Port | null;
  onPickPort: (p: Port) => void;
  onClearPort: () => void;
  onDirections: () => void;
  onOpenTool: (t: 'zones' | 'vessels' | 'about') => void;
  embedded?: boolean; // rendered inside the left panel (no own shadow)
}

/** Floating "Search ports" card with menu and Directions button. */
export const SearchCard: React.FC<Props> = ({ selectedPort, onPickPort, onClearPort, onDirections, onOpenTool, embedded }) => {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [menu, setMenu] = useState(false);
  const { results, loading, error } = usePortSearch(query, focused);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setMenu(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const shown = focused ? query : selectedPort?.name ?? query;

  return (
    <div ref={ref} className={`relative w-full rounded-lg bg-white ${embedded ? '' : 'shadow-[0_2px_4px_rgba(0,0,0,0.2),0_-1px_0_rgba(0,0,0,0.02)]'}`}>
      <div className="flex h-12 items-center gap-1 pl-2 pr-1">
        <button type="button" onClick={() => setMenu(!menu)} className="flex h-10 w-10 items-center justify-center rounded-full text-gsub hover:bg-[#f1f3f4]" aria-label="Menu" title="Tools">
          <Menu className="h-5 w-5" />
        </button>
        <input
          value={shown}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            setFocused(true);
            setQuery('');
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && results[0]) {
              onPickPort(results[0]);
              (e.target as HTMLInputElement).blur();
            }
            if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
          }}
          placeholder="Search ports"
          className="h-full min-w-0 flex-1 bg-transparent px-1 text-[15px] text-gtext placeholder:text-gsub focus:outline-none"
          aria-label="Search ports"
        />
        {selectedPort && !focused ? (
          <button type="button" onClick={onClearPort} className="flex h-10 w-10 items-center justify-center rounded-full text-gsub hover:bg-[#f1f3f4]" aria-label="Clear">
            <X className="h-5 w-5" />
          </button>
        ) : (
          <span className="flex h-10 w-10 items-center justify-center text-gsub"><Search className="h-5 w-5" /></span>
        )}
        <div className="h-6 w-px bg-gray-200" />
        <button type="button" onClick={onDirections} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-[#f1f3f4]" title="Directions" aria-label="Directions">
          <span className="flex h-6 w-6 rotate-45 items-center justify-center rounded-[4px] bg-gblue">
            <CornerUpRight className="h-3.5 w-3.5 -rotate-45 text-white" strokeWidth={3} />
          </span>
        </button>
      </div>

      {focused && (
        <div className="border-t border-gray-200">
          <PortResults query={query} results={results} loading={loading} error={error} onPick={(p) => { onPickPort(p); setQuery(''); (document.activeElement as HTMLElement)?.blur(); }} />
        </div>
      )}

      {menu && (
        <div className="absolute left-2 top-12 z-10 w-64 rounded-lg bg-white py-2 shadow-[0_2px_10px_rgba(0,0,0,0.25)]">
          {([
            ['zones', <ShieldBan key="z" className="h-5 w-5 text-[#d93025]" />, 'Exclusion zones'],
            ['vessels', <Ship key="v" className="h-5 w-5 text-gsub" />, 'Vessels'],
            ['about', <Info key="a" className="h-5 w-5 text-gsub" />, 'About the data'],
          ] as const).map(([id, icon, label]) => (
            <button key={id} type="button" onClick={() => { setMenu(false); onOpenTool(id); }} className="flex w-full items-center gap-4 px-4 py-2.5 text-left text-sm text-gtext hover:bg-[#f1f3f4]">
              {icon} {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
