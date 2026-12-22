import React from 'react';

/** VoyageIQ mark: a compass rose inside a ring, with the wordmark. */
export const Logo: React.FC<{ compact?: boolean; className?: string }> = ({ compact = false, className = '' }) => (
  <span className={`inline-flex items-center gap-2.5 ${className}`}>
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="14.5" fill="none" stroke="#5ed3e6" strokeOpacity="0.45" strokeWidth="1.5" />
      <path d="M16 4.5 L19.2 16 L16 27.5 L12.8 16 Z" fill="#5ed3e6" />
      <path d="M4.5 16 L16 12.8 L27.5 16 L16 19.2 Z" fill="#e6edf5" fillOpacity="0.55" />
      <circle cx="16" cy="16" r="2.2" fill="#040a13" stroke="#5ed3e6" strokeWidth="1.2" />
    </svg>
    {!compact && <span className="text-[15px] font-semibold tracking-[0.22em] text-ink">VOYAGEIQ</span>}
  </span>
);

/** GitHub mark (for the link to the repository). */
export const GithubIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
);
