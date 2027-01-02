import React, { useEffect, useId, useRef } from 'react';
import {
  AlertOctagon, AlertTriangle, CheckCircle2, CircleDashed, CircleSlash, Clock3, Database, FlaskConical, History, Info, Radio, ShieldAlert, XCircle,
} from 'lucide-react';
import type { ApiError } from '../../services/api';
import type { Alert, DataSource, DataStatus, Place, RiskClass, ServiceState, VoyageStatus } from '../api/types';
import { NO_DATA, RISK, riskClassOf, securityBin } from '../lib/classify';
import { age, num, percent, utc } from '../lib/format';
import { SERVICE_LABEL, SOURCE_LABEL, STATUS_LABEL } from '../lib/labels';

// ------------------------------------------------------------- feedback
/** "origin.fuelPrice" to "Fuel price" */
const fieldName = (path: string) => {
  const words = (path.split('.').pop() ?? path).replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function ErrorNote({ error, title, onRetry, children }: { error: ApiError; title?: string; onRetry?: () => void; children?: React.ReactNode }) {
  const reason = ['reason', 'hint', 'detail'].map((k) => error.details[k]).find((v): v is string => typeof v === 'string' && v !== error.message);
  const wait = error.details.retry_after_s;
  const fields = error.details.fields && typeof error.details.fields === 'object' ? Object.entries(error.details.fields) : [];
  return (
    <div role="alert" className="rounded-lg border border-[#8A4A5E] bg-[#2A1626] p-3">
      <div className="flex gap-2.5">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          {title && <p className="font-semibold">{title}</p>}
          {fields.length ? <><p>Some values were not accepted.</p>{fields.map(([k, m]) => <p key={k}><span className="font-medium">{fieldName(k)}:</span> {String(m)}</p>)}</> : <p>{error.message}</p>}
          {reason && <p className="text-muted">{reason}</p>}
          {typeof wait === 'number' && <p className="text-muted">Try again in {Math.ceil(wait)} s.</p>}
          {children}
          {error.requestId && <p className="break-all text-xs text-faint">Reference {error.requestId}</p>}
          {onRetry && <button type="button" className="ops-btn ops-btn-sm mt-1" onClick={onRetry}>Try again</button>}
        </div>
      </div>
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: React.ReactNode }) {
  const Icon = tone === 'warn' ? AlertTriangle : Info;
  return (
    <div className={`flex gap-2.5 rounded-lg border p-3 ${tone === 'warn' ? 'border-[#6E6232] bg-[#221F1C]' : 'border-line bg-deep'}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone === 'warn' ? 'text-warn' : 'text-accent'}`} aria-hidden="true" />
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}

export const Loading = ({ label, rows = 3 }: { label: string; rows?: number }) => (
  <div role="status" className="space-y-3 py-1">
    <span className="sr-only">{label}</span>
    {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton h-5" style={{ width: `${92 - i * 14}%` }} />)}
  </div>
);

export const Empty = ({ title, children }: { title: string; children?: React.ReactNode }) => (
  <div className="py-4 text-muted"><p className="font-medium text-ink">{title}</p>{children && <div className="mt-1 space-y-3">{children}</div>}</div>
);

// --------------------------------------------------------------- badges
const RISK_ICON: Record<RiskClass, typeof Info> = { LOW: CheckCircle2, MODERATE: AlertTriangle, HIGH: ShieldAlert, SEVERE: AlertOctagon };

/** Risk as icon, word and number; the colour only repeats them. */
export function RiskBadge({ score, classification, low, high }: { score: number | null | undefined; classification?: RiskClass | null; low?: number | null; high?: number | null }) {
  const c = classification ?? riskClassOf(score);
  if (!c) return <span className="inline-flex items-center gap-1.5 text-muted"><CircleSlash className="h-4 w-4" aria-hidden="true" /> Not available</span>;
  const Icon = RISK_ICON[c];
  return (
    <span className="tabular inline-flex items-center gap-1.5 whitespace-nowrap">
      <Icon className="h-4 w-4 shrink-0" style={{ color: RISK[c].color }} aria-hidden="true" />
      <span>{RISK[c].label} {num(score)}</span>
      {typeof low === 'number' && typeof high === 'number' && <span className="text-muted">({num(low)}–{num(high)})</span>}
    </span>
  );
}

export function SecurityBadge({ level }: { level: number | null | undefined }) {
  const bin = securityBin(level);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {bin === NO_DATA ? <CircleSlash className="h-4 w-4 text-muted" aria-hidden="true" /> : <ShieldAlert className="h-4 w-4 shrink-0" style={{ color: bin.color }} aria-hidden="true" />}
      {bin.label}
    </span>
  );
}

const STATUS_ICON: Record<DataStatus, typeof Info> = { LIVE: Radio, CACHED: Database, HISTORICAL: History, SYNTHETIC: FlaskConical, UNAVAILABLE: CircleSlash };
const DATA_LABEL: Record<DataStatus, string> = { LIVE: 'Live', CACHED: 'Cached', HISTORICAL: 'Historical', SYNTHETIC: 'Synthetic', UNAVAILABLE: 'Unavailable' };

export function DataStatusBadge({ status }: { status: DataStatus }) {
  const Icon = STATUS_ICON[status] ?? Info;
  const tone = status === 'LIVE' ? 'text-ok' : status === 'SYNTHETIC' ? 'text-warn' : status === 'UNAVAILABLE' ? 'text-danger' : 'text-accent';
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${tone}`}><Icon className="h-3.5 w-3.5" aria-hidden="true" />{DATA_LABEL[status] ?? status}</span>;
}

const VOYAGE_TONE: Record<VoyageStatus, string> = {
  DRAFT: 'text-muted', PLANNED: 'text-accent', ROUTE_SELECTED: 'text-accent', ACTIVE: 'text-ok', COMPLETED: 'text-muted', CANCELLED: 'text-faint',
};
const VOYAGE_ICON: Record<VoyageStatus, typeof Info> = {
  DRAFT: CircleDashed, PLANNED: Clock3, ROUTE_SELECTED: CheckCircle2, ACTIVE: Radio, COMPLETED: CheckCircle2, CANCELLED: CircleSlash,
};
export function VoyageStatusBadge({ status }: { status: VoyageStatus }) {
  const Icon = VOYAGE_ICON[status];
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${VOYAGE_TONE[status]}`}><Icon className="h-3.5 w-3.5" aria-hidden="true" />{STATUS_LABEL[status]}</span>;
}

const SEVERITY = {
  INFO: { icon: Info, label: 'Info', color: '#7CC0EC' },
  WARNING: { icon: AlertTriangle, label: 'Warning', color: '#F0D878' },
  CRITICAL: { icon: AlertOctagon, label: 'Critical', color: '#FF93AC' },
} as const;
export function SeverityTag({ severity }: { severity: Alert['severity'] }) {
  const s = SEVERITY[severity] ?? SEVERITY.INFO;
  return <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: s.color }}><s.icon className="h-4 w-4" aria-hidden="true" />{s.label}</span>;
}

// ------------------------------------------------------------- sources
export function SourceList({ sources }: { sources: DataSource[] }) {
  if (!sources.length) return <p className="text-muted">No sources were reported.</p>;
  return (
    <ul className="divide-y divide-line">
      {sources.map((s, i) => {
        const fetched = age(s.retrievedAt);
        return (
          <li key={`${s.kind}-${i}`} className="py-2.5 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <span className="font-medium">{SOURCE_LABEL[s.kind] ?? s.kind}</span>
              <DataStatusBadge status={s.status} />
            </div>
            <p className="text-muted">
              {s.provider}
              {fetched && <> · <time dateTime={s.retrievedAt!} title={utc(s.retrievedAt)}>{s.status === 'HISTORICAL' ? 'dated' : 'retrieved'} {fetched}</time></>}
              {s.validUntil && <> · valid until {utc(s.validUntil)}</>}
              {s.coverage !== null && s.coverage !== undefined && <> · covers {percent(s.coverage)}</>}
            </p>
            {s.note && <p className="text-muted">{s.note}</p>}
            {s.attribution && <p className="text-xs text-faint">{s.attribution}</p>}
          </li>
        );
      })}
    </ul>
  );
}

const SERVICE = {
  UP: { icon: CheckCircle2, label: 'Up', cls: 'text-ok' },
  DEGRADED: { icon: AlertTriangle, label: 'Degraded', cls: 'text-warn' },
  DOWN: { icon: XCircle, label: 'Down', cls: 'text-danger' },
  DISABLED: { icon: CircleSlash, label: 'Disabled', cls: 'text-muted' },
} as const;
export function ServiceList({ services }: { services: ServiceState[] }) {
  return (
    <ul className="space-y-1.5">
      {services.map((s) => {
        const st = SERVICE[s.state] ?? SERVICE.DISABLED;
        return (
          <li key={s.name}>
            <div className="flex items-center justify-between gap-3">
              <span>{SERVICE_LABEL[s.name] ?? s.name}</span>
              <span className={`inline-flex items-center gap-1.5 ${st.cls}`}><st.icon className="h-3.5 w-3.5" aria-hidden="true" />{st.label}</span>
            </div>
            {s.state !== 'UP' && s.detail && <p className="text-xs text-muted">{s.detail}</p>}
          </li>
        );
      })}
    </ul>
  );
}

// --------------------------------------------------------------- layout
export function Section({ title, aside, children, className = '' }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`min-w-0 ${className}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2"><h2 id={id} className="ops-h2">{title}</h2>{aside}</div>
      {children}
    </section>
  );
}

export function PageHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-xl font-semibold tracking-tight">{title}</h1>{children}</div>;
}

/** Scrolling page with readable width, for everything that is not map-led. */
export const PageBody = ({ children, width = 'max-w-5xl' }: { children: React.ReactNode; width?: string }) => (
  // relative: sr-only labels are absolutely positioned and would otherwise stretch the document below the app
  <div className="scrollbar-thin relative h-full overflow-y-auto"><div className={`mx-auto ${width} px-4 py-6 sm:px-6`}>{children}</div></div>
);

// ---------------------------------------------------------------- forms
export function Field({ label, hint, error, children, className = '' }: {
  label: string; hint?: React.ReactNode; error?: string | null; className?: string;
  children: (p: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => React.ReactNode;
}) {
  const id = useId();
  const note = error || hint;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block font-medium">{label}</label>
      {children({ id, 'aria-describedby': note ? `${id}-n` : undefined, 'aria-invalid': error ? true : undefined })}
      {note && <p id={`${id}-n`} className={`mt-1 text-[0.8125rem] ${error ? 'text-danger' : 'text-muted'}`}>{note}</p>}
    </div>
  );
}

/** Modal built on <dialog>: focus trap, Escape and focus return come from the browser. */
export function Dialog({ title, onClose, children, busy = false }: { title: string; onClose: () => void; children: React.ReactNode; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <h2 id={id} className="mb-3 text-lg font-semibold">{title}</h2>
      {children}
    </dialog>
  );
}

export const Places = ({ v }: { v: { origin: Place; destination: Place } }) => (
  <span><span>{v.origin.name}</span> <span aria-label="to" className="text-faint">→</span> <span>{v.destination.name}</span></span>
);
