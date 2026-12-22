import React, { useState } from 'react';
import { Info } from 'lucide-react';

export const NOT_FOR_NAVIGATION =
  'Decision support only, not for navigation. Routes use OpenStreetMap coastline data without depths, traffic separation schemes, weather or navigational warnings.';

/** Small persistent "not for navigation" notice; expands to the full text. */
export const NoticePill: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      aria-expanded={open}
      title={NOT_FOR_NAVIGATION}
      className={`glass flex max-w-[min(520px,calc(100vw-24px))] items-start gap-1.5 rounded-full px-3 py-1.5 text-left text-[11px] text-muted ${open ? 'rounded-2xl' : ''} ${className}`}
    >
      <Info className="mt-px h-3.5 w-3.5 shrink-0 text-warn" />
      <span>{open ? NOT_FOR_NAVIGATION : 'Decision support only · not for navigation'}</span>
    </button>
  );
};
