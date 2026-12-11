import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { ApiError } from '../services/api';

interface Props {
  error: ApiError | null;
  onDismiss?: () => void;
  compact?: boolean;
}

interface FieldError {
  loc?: (string | number)[];
  msg?: string;
}

/** Renders an ApiError from the v1 error envelope (code, message, details, request id). */
export const ErrorAlert: React.FC<Props> = ({ error, onDismiss, compact }) => {
  if (!error) return null;
  const fieldErrors = Array.isArray(error.details?.errors) ? (error.details.errors as FieldError[]) : [];
  const otherDetails = Object.fromEntries(Object.entries(error.details ?? {}).filter(([k]) => k !== 'errors'));
  const retry = typeof error.details?.retry_after_s === 'number' ? (error.details.retry_after_s as number) : null;

  return (
    <div role="alert" className="rounded-lg border border-rose-800/70 bg-rose-950/50 p-3 text-xs text-rose-100">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-rose-900/80 px-1.5 py-0.5 font-mono text-[10px] text-rose-200">{error.code}</span>
            {error.status > 0 && <span className="text-[10px] text-rose-300/70">HTTP {error.status}</span>}
          </div>
          <p className="leading-snug">{error.message}</p>
          {retry !== null && <p className="text-rose-300">Retry in about {retry} s.</p>}
          {!compact && fieldErrors.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-rose-200/90">
              {fieldErrors.map((fe, i) => (
                <li key={i}>
                  <span className="font-mono">{(fe.loc ?? []).filter((l) => l !== 'body').join('.')}</span>: {fe.msg}
                </li>
              ))}
            </ul>
          )}
          {!compact && Object.keys(otherDetails).length > 0 && (
            <details className="text-rose-200/80">
              <summary className="cursor-pointer select-none">Details</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px]">
                {JSON.stringify(otherDetails, null, 2)}
              </pre>
            </details>
          )}
          {error.requestId && <p className="font-mono text-[10px] text-rose-300/60">request id {error.requestId}</p>}
        </div>
        {onDismiss && (
          <button type="button" onClick={onDismiss} className="text-rose-300 hover:text-white" aria-label="Dismiss error">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
};
