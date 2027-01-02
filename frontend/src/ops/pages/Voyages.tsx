import { listVoyages } from '../api/platform';
import type { VoyageStatus } from '../api/types';
import { nm, utc } from '../lib/format';
import { STATUS_LABEL } from '../lib/labels';
import { ops } from '../lib/opsRouter';
import { useLoad } from '../lib/useLoad';
import { Empty, ErrorNote, Loading, PageBody, PageHead, Places, RiskBadge, VoyageStatusBadge } from '../ui/kit';

const SIZE = 20;
const href = (status: VoyageStatus | null, page = 0) => {
  const sp = new URLSearchParams();
  if (status) sp.set('status', status);
  if (page) sp.set('page', String(page));
  const q = sp.toString();
  return `${ops('voyages')}${q ? `?${q}` : ''}`;
};

export default function Voyages({ query }: { query: URLSearchParams }) {
  const raw = query.get('status');
  const status = raw && raw in STATUS_LABEL ? (raw as VoyageStatus) : null;
  const page = Math.max(0, Math.trunc(Number(query.get('page')) || 0));
  const { data, error, loading, reload } = useLoad((s) => listVoyages({ status, page, size: SIZE }, s), `${status}-${page}`);
  const last = data ? Math.max(0, Math.ceil(data.total / (data.size || SIZE)) - 1) : 0;
  return (
    <PageBody width="max-w-6xl">
      <PageHead title="Voyages"><a className="ops-btn ops-btn-primary" href={ops('voyages', 'new')}>New voyage</a></PageHead>
      <nav aria-label="Filter by status" className="scrollbar-thin -mx-4 mb-4 flex gap-1 overflow-x-auto px-4 pb-1">
        {([null, ...Object.keys(STATUS_LABEL)] as (VoyageStatus | null)[]).map((s) => (
          <a key={s ?? 'all'} href={href(s)} aria-current={s === status ? 'true' : undefined} className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 font-medium ${s === status ? 'bg-raised text-ink' : 'text-muted hover:text-ink'}`}>{s ? STATUS_LABEL[s] : 'All'}</a>
        ))}
      </nav>
      {error && <ErrorNote error={error} onRetry={() => void reload()} />}
      {loading && !data && <Loading label="Loading voyages" rows={6} />}
      {data && data.items.length === 0 && (
        <Empty title={status ? `No voyages with status “${STATUS_LABEL[status].toLowerCase()}”` : page ? 'Nothing on this page' : 'No voyages yet'}>{page > 0 && <a className="ops-link" href={href(status)}>First page</a>}</Empty>
      )}
      {data && data.items.length > 0 && (
        <>
          <table className="ops-table max-md:hidden">
            <thead><tr>{['Voyage', 'Vessel', 'Departure', 'Status', 'Selected route', 'Risk', 'Alerts'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>
              {data.items.map((v) => (
                <tr key={v.id}>
                  <td><a className="ops-link font-semibold" href={ops('voyages', v.id)}>{v.name}</a><span className="block text-muted"><Places v={v} /></span></td>
                  <td>{v.vesselName}</td><td className="whitespace-nowrap">{utc(v.departureTime)}</td><td><VoyageStatusBadge status={v.status} /></td>
                  <td>{v.selectedCandidateLabel ? <>{v.selectedCandidateLabel}<span className="block text-muted">{nm(v.distanceNm)}</span></> : <span className="text-muted">None yet</span>}</td>
                  <td>{v.selectedCandidateLabel ? <RiskBadge score={v.riskScore} /> : <span className="text-muted">–</span>}</td>
                  <td>{v.openAlerts > 0 ? <span className="font-medium text-warn">{v.openAlerts} open</span> : <span className="text-muted">None</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="divide-y divide-line md:hidden">
            {data.items.map((v) => (
              <li key={v.id} className="py-3">
                <div className="flex items-center justify-between gap-3"><a className="ops-link font-semibold" href={ops('voyages', v.id)}>{v.name}</a><VoyageStatusBadge status={v.status} /></div>
                <p className="text-muted"><Places v={v} /></p>
                <p className="tabular text-muted">{v.vesselName} · {utc(v.departureTime)}</p>
                {v.selectedCandidateLabel && <p className="tabular flex flex-wrap gap-x-4"><RiskBadge score={v.riskScore} /><span className="text-muted">{v.selectedCandidateLabel}, {nm(v.distanceNm)}</span></p>}
                {v.openAlerts > 0 && <p className="text-warn">{v.openAlerts} open {v.openAlerts === 1 ? 'alert' : 'alerts'}</p>}
              </li>
            ))}
          </ul>
          <div className="tabular mt-5 flex items-center justify-between gap-3 text-muted">
            <span>{data.page * data.size + 1}–{data.page * data.size + data.items.length} of {data.total}</span>
            {last > 0 && (
              <nav aria-label="Pages" className="flex gap-2">
                {page > 0 && <a className="ops-btn ops-btn-sm" href={href(status, page - 1)}>Previous</a>}
                {page < last && <a className="ops-btn ops-btn-sm" href={href(status, page + 1)}>Next</a>}
              </nav>
            )}
          </div>
        </>
      )}
    </PageBody>
  );
}
