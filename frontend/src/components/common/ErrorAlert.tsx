import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { ApiError } from '../../services/api';

interface Props {
  error: ApiError | null;
  onDismiss?: () => void;
  compact?: boolean;
}

interface FieldError {
  loc?: (string | number)[];
  msg?: string;
}

/** Plain-language headline per error code; the server's message follows as the explanation. */
const TITLES: Record<string, string> = {
  PORT_NOT_SNAPPABLE: 'That point is not near navigable water',
  PORT_NOT_CONNECTABLE: 'That point could not be connected to the open sea',
  NO_FEASIBLE_ROUTE: 'No sea route was found',
  VALIDATION_FAILED: 'No route passed the land-avoidance checks',
  CONSTRAINT_CONFLICT: 'The exclusion zones block every route',
  INVALID_GEOMETRY: 'The request contains an invalid shape or position',
  RATE_LIMITED: 'Too many requests',
  ENGINE_BUSY: 'The routing engine is busy',
  ROUTE_TIMEOUT: 'The route took too long to compute',
  ENGINE_NOT_READY: 'The routing engine is still starting',
  ENGINE_UNAVAILABLE: 'The routing engine is unavailable',
  PAYLOAD_TOO_LARGE: 'The request is too large',
  WRITES_DISABLED: 'Shared records are read-only on this server',
  WRITE_ACCESS_REQUIRED: 'This change needs operator access',
  NOT_FOUND: 'Not found',
  NETWORK_ERROR: 'The server could not be reached',
  TIMEOUT: 'The server did not answer in time',
  VALIDATION_ERROR: 'Some inputs are not valid',
  INTERNAL_ERROR: 'The server hit an unexpected error',
};

/** An ApiError for people: headline, explanation, retry hint; codes and request id under "Technical details". */
export const ErrorAlert: React.FC<Props> = ({ error, onDismiss, compact }) => {
  if (!error) return null;
  const fieldErrors = Array.isArray(error.details?.errors) ? (error.details.errors as FieldError[]) : [];
  const otherDetails = Object.fromEntries(Object.entries(error.details ?? {}).filter(([k]) => k !== 'errors' && k !== 'retry_after_s'));
  const retry = typeof error.details?.retry_after_s === 'number' ? (error.details.retry_after_s as number) : null;
  const title = TITLES[error.code] ?? 'Something went wrong';

  return (
    <div role="alert" className="rounded-xl border border-danger/30 bg-danger/[0.08] p-3 text-xs text-ink">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-[13px] font-medium text-ink">{title}</p>
          <p className="leading-relaxed text-muted">{error.message}</p>
          {retry !== null && <p className="text-warn">You can try again in about {Math.ceil(retry)} s.</p>}
          {!compact && fieldErrors.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-muted">
              {fieldErrors.map((fe, i) => (
                <li key={i}>{(fe.loc ?? []).filter((l) => l !== 'body').join(' › ')}: {fe.msg}</li>
              ))}
            </ul>
          )}
          {!compact && (
            <details className="pt-0.5 text-faint">
              <summary className="cursor-pointer select-none text-[11px] hover:text-muted">Technical details</summary>
              <div className="mt-1 space-y-1 font-mono text-[10px] leading-relaxed">
                <div>{error.code}{error.status > 0 ? ` · HTTP ${error.status}` : ''}{error.requestId ? ` · request ${error.requestId}` : ''}</div>
                {Object.keys(otherDetails).length > 0 && (
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(otherDetails, null, 2)}</pre>
                )}
              </div>
            </details>
          )}
        </div>
        {onDismiss && (
          <button type="button" onClick={onDismiss} className="rounded-md p-0.5 text-faint hover:text-ink" aria-label="Dismiss error">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
};
