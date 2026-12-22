import React, { useState } from 'react';
import type { Endpoint } from '../../../types';
import { usePortSearch } from '../../../hooks/usePortSearch';
import { PortResults } from '../../common/PortResults';
import { fmtCoord } from '../../../lib/geo';

interface Props {
  value: Endpoint | null;
  placeholder: string;
  onChange: (e: Endpoint) => void;
  onChooseOnMap: () => void;
  picking: boolean;
  autoFocus?: boolean;
}

/** One directions field: port search (GET /api/v1/ports?q=) or "Choose on map". */
export const PortField: React.FC<Props> = ({ value, placeholder, onChange, onChooseOnMap, picking, autoFocus }) => {
  const [focused, setFocused] = useState(false);
  const [query, setQuery] = useState('');
  const { results, loading, error } = usePortSearch(query, focused, 6);
  const display = focused ? query : picking ? 'Click on the map…' : value ? (value.portId ? value.label : `${value.label} (${fmtCoord(value)})`) : '';

  return (
    <div className="relative">
      <input
        value={display}
        autoFocus={autoFocus}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => {
          setFocused(true);
          setQuery('');
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && results[0]) {
            const p = results[0];
            onChange({ lon: p.lon, lat: p.lat, label: p.name, portId: p.id });
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
        }}
        placeholder={placeholder}
        className={`h-9 w-full rounded-md border px-3 text-sm text-gtext placeholder:text-gsub focus:border-gblue focus:outline-none focus:ring-1 focus:ring-gblue ${picking ? 'border-gblue bg-[#e8f0fe]' : 'border-[#dadce0] bg-white'}`}
      />
      {focused && (
        <div className="absolute left-0 right-0 top-10 z-20 rounded-lg bg-white shadow-[0_2px_10px_rgba(0,0,0,0.25)]">
          <PortResults
            query={query}
            results={results}
            loading={loading}
            error={error}
            onChooseOnMap={() => {
              onChooseOnMap();
              (document.activeElement as HTMLElement)?.blur();
            }}
            onPick={(p) => {
              onChange({ lon: p.lon, lat: p.lat, label: p.name, portId: p.id });
              (document.activeElement as HTMLElement)?.blur();
            }}
          />
        </div>
      )}
    </div>
  );
};
