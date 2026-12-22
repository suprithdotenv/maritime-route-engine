import React from 'react';
import type { Toast } from '../../hooks/useToasts';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

const ICON = { ok: CheckCircle2, info: Info, warn: AlertTriangle };
const TONE = { ok: 'text-ok', info: 'text-accent', warn: 'text-warn' };

export const Toaster: React.FC<{ toasts: Toast[]; onDismiss: (id: number) => void; className?: string }> = ({ toasts, onDismiss, className = '' }) => (
  <div className={`pointer-events-none flex flex-col items-center gap-2 ${className}`} role="status" aria-live="polite">
    {toasts.map((t) => {
      const Icon = ICON[t.kind];
      return (
        <div key={t.id} className="glass rise pointer-events-auto flex max-w-[min(440px,calc(100vw-24px))] items-center gap-2.5 rounded-xl py-2 pl-3 pr-1.5 text-[13px] text-ink">
          <Icon className={`h-4 w-4 shrink-0 ${TONE[t.kind]}`} />
          <span className="min-w-0 flex-1">{t.text}</span>
          <button type="button" onClick={() => onDismiss(t.id)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-white/5 hover:text-ink" aria-label="Dismiss">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      );
    })}
  </div>
);
