import React from 'react';

interface Props extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  icon?: React.ReactNode;
}

/** Google-style filter chip. */
export const Chip: React.FC<Props> = ({ active, icon, children, className = '', ...rest }) => (
  <button
    type="button"
    {...rest}
    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors disabled:opacity-40 ${
      active ? 'border-[#d2e3fc] bg-[#e8f0fe] text-[#1967d2]' : 'border-[#dadce0] bg-white text-gtext hover:bg-[#f1f3f4]'
    } ${className}`}
  >
    {icon}
    {children}
  </button>
);
