import { useId, useMemo, useState } from 'react';
import { parseCoordinates } from '../../services/geocode';
import { usePortSearch } from '../../hooks/usePortSearch';
import { fmtCoord } from '../../lib/geo';
import type { Place } from '../api/types';

/** Combobox over the port catalogue; typed coordinates are offered as the first option. */
export function PlaceField({ label, value, onChange, error }: { label: string; value: Place | null; onChange: (p: Place | null) => void; error?: string | null }) {
  const id = useId();
  const [text, setText] = useState<string | null>(null); // null while not editing
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const query = text ?? '';
  const { results, loading, error: searchError } = usePortSearch(query, open && query.trim().length > 0, 7);
  const coords = useMemo(() => parseCoordinates(query), [query]);
  const options: { key: string; title: string; detail: string; place: Place }[] = [
    ...(coords ? [{ key: 'coords', title: fmtCoord(coords), detail: 'Use these coordinates', place: { name: fmtCoord(coords), ...coords } }] : []),
    ...(query.trim() ? results.map((p) => ({ key: p.id, title: p.name, detail: p.country, place: { name: p.name, lon: p.lon, lat: p.lat } })) : []),
  ];
  const at = Math.min(active, options.length - 1);
  const choose = (p: Place) => {
    onChange(p);
    setText(null);
    setOpen(false);
  };
  const showList = open && query.trim().length > 0;

  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); setText(null); } }}>
      <label htmlFor={id} className="mb-1.5 block font-medium">{label}</label>
      <input
        id={id} className="field" role="combobox" autoComplete="off" spellCheck={false} placeholder="Port name, or 1.26, 103.84"
        aria-expanded={showList} aria-controls={`${id}-l`} aria-autocomplete="list" aria-invalid={error ? true : undefined} aria-describedby={`${id}-n`}
        aria-activedescendant={showList && options[at] ? `${id}-o${at}` : undefined}
        value={text ?? value?.name ?? ''}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (!e.target.value) onChange(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (options.length) setActive((at + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
          } else if (e.key === 'Enter' && showList) {
            e.preventDefault();
            if (options[at]) choose(options[at].place);
          } else if (e.key === 'Escape') {
            setOpen(false);
            setText(null);
          }
        }}
      />
      <p id={`${id}-n`} className={`mt-1 text-[0.8125rem] ${error ? 'text-danger' : 'text-muted'}`}>
        {error ?? (value ? fmtCoord(value) : 'Latitude first when typing coordinates')}
      </p>
      {showList && (
        <div className="absolute inset-x-0 top-[4.4rem] z-30 overflow-hidden rounded-lg border border-[#35526B] bg-panel shadow-xl">
          <ul id={`${id}-l`} role="listbox" aria-label={label}>
            {options.map((o, i) => (
              <li
                key={o.key} id={`${id}-o${i}`} role="option" aria-selected={i === at}
                className={`cursor-pointer px-3 py-2 ${i === at ? 'bg-raised' : ''}`}
                onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); choose(o.place); }}
              >
                {o.title} <span className="text-muted">{o.detail}</span>
              </li>
            ))}
          </ul>
          {searchError ? <p className="px-3 py-2 text-danger">Port search failed: {searchError.message} You can type coordinates.</p>
            : loading && !options.length ? <p className="px-3 py-2 text-muted">Searching…</p>
              : !options.length && <p className="px-3 py-2 text-muted">No port found. Try another spelling or type coordinates.</p>}
        </div>
      )}
    </div>
  );
}
