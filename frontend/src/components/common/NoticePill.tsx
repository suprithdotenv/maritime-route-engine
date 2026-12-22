import React, { useState } from 'react';
import { Info } from 'lucide-react';

export const NOT_FOR_NAVIGATION =
  'Decision support only — not for navigation. Routes use OpenStreetMap coastline data without depths, traffic separation schemes or navigational warnings.';

/** Small persistent "not for navigation" pill; expands to the full notice. */
export const NoticePill: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      role="note"
      title={NOT_FOR_NAVIGATION}
      className={`flex max-w-[min(560px,calc(100vw-24px))] items-start gap-1.5 rounded-full bg-[#202124]/85 px-3 py-1.5 text-left text-[11px] text-white shadow-md backdrop-blur ${open ? 'rounded-2xl' : ''} ${className}`}
    >
      <Info className="mt-px h-3.5 w-3.5 shrink-0 text-[#fdd663]" />
      <span>{open ? NOT_FOR_NAVIGATION : 'Decision support only — not for navigation'}</span>
    </button>
  );
};
