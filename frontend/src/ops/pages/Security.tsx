import { Suspense, lazy, useMemo } from 'react';
import { getSecurityAreas } from '../api/platform';
import { utcDate } from '../lib/format';
import { useLoad } from '../lib/useLoad';
import { MetricLegend } from '../map/MetricLegend';
import { DataStatusBadge, Empty, ErrorNote, Loading, Section, SecurityBadge, SourceList } from '../ui/kit';

const OpsMap = lazy(() => import('../map/OpsMap'));
const webUrl = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);
const readable = (s: string) => { const t = s.replace(/_/g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

export default function Security() {
  const { data, error, reload } = useLoad((s) => getSecurityAreas(s), 'security');
  const areas = useMemo(() => [...(data?.items ?? [])].sort((a, b) => b.level - a.level || a.name.localeCompare(b.name)), [data]);
  return (
    <div className="scrollbar-thin flex h-full flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      <div className="relative h-[42vh] min-h-64 shrink-0 bg-deep lg:h-full lg:flex-1">
        <Suspense fallback={<div className="flex h-full items-center justify-center text-muted">Loading the map…</div>}><OpsMap label="Map of security areas" areas={areas} fitKey={data ? 'loaded' : ''} /></Suspense>
      </div>
      <div className="scrollbar-thin space-y-6 border-line bg-panel p-4 sm:p-5 lg:w-[27rem] lg:overflow-y-auto lg:border-l">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Security areas</h1>
          <p className="mt-1 text-muted">Reference areas used when routes are assessed. Boundaries marked approximate are simplified. Check current advisories before sailing.</p>
        </div>
        <MetricLegend metric="security" hasMissing={false} />
        {error && <ErrorNote error={error} onRetry={() => void reload()} />}
        {!data && !error && <Loading label="Loading security areas" rows={6} />}
        {data && areas.length === 0 && <Empty title="No areas on record"><p>This does not mean there is no threat.</p></Empty>}
        {areas.length > 0 && (
          <ul className="divide-y divide-line border-y border-line">
            {areas.map((a) => (
              <li key={a.id} className="space-y-1.5 py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3"><h2 className="ops-h2">{a.name}</h2><SecurityBadge level={a.level} /></div>
                <p className="text-muted">{[a.category && readable(a.category), a.approximate && 'approximate boundary'].filter(Boolean).join(', ')}</p>
                {a.summary && <p>{a.summary}</p>}
                {a.guidance && <p><span className="font-medium">Guidance:</span> {a.guidance}</p>}
                <p className="text-[0.8125rem] text-muted">
                  {webUrl(a.sourceUrl) ? <a className="ops-link" href={webUrl(a.sourceUrl)!} target="_blank" rel="noopener noreferrer">{a.source ?? 'Source'}</a> : a.source ?? 'Source not stated'}
                  {a.publishedAt && `, published ${utcDate(a.publishedAt)}`}{a.reviewedAt && `, reviewed ${utcDate(a.reviewedAt)}`}
                </p>
                <p className="text-[0.8125rem]"><DataStatusBadge status={a.status} /></p>
              </li>
            ))}
          </ul>
        )}
        {data && <Section title="Data sources"><SourceList sources={data.sources} /></Section>}
      </div>
    </div>
  );
}
