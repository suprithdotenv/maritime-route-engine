import type { Plan, PlanCandidate } from '../api/types';
import { num, percent } from '../lib/format';
import { scorePoints, weightShares } from '../lib/classify';
import { PRIORITY, PRIORITY_KEYS } from '../lib/labels';

/** Stacked contributions per candidate on a fixed 0–100 scale, then the arithmetic for the route in view. */
export function ScoreChart({ plan, focus }: { plan: Plan; focus: PlanCandidate }) {
  const scored = plan.candidates.filter((c) => c.score);
  if (!scored.length) return <p className="text-muted">Scores are not available for this plan.</p>;
  const used = PRIORITY_KEYS.filter((k) => scored.some((c) => c.score!.components.some((x) => x.key === k)));
  const components = focus.score?.components ?? [];
  const shares = weightShares(components);
  const points = scorePoints(focus);
  return (
    <div>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-muted" aria-label="Score parts">
        {used.map((k) => <li key={k} className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: PRIORITY[k].color }} aria-hidden="true" />{PRIORITY[k].label}</li>)}
      </ul>
      <ul className="space-y-2.5" aria-label="Score by route, out of 100">
        {scored.map((c) => (
          <li key={c.id} className="grid grid-cols-[minmax(4.5rem,9rem)_1fr_2.5rem] items-center gap-3">
            <span className={`truncate ${c.id === focus.id ? 'font-semibold' : 'text-muted'}`} title={c.label}>{c.label}</span>
            <span className="flex h-4 gap-[2px] border-l border-[#35526B]">
              {scorePoints(c).filter((p) => p.points > 0).map((p, i, all) => {
                const def = PRIORITY[p.key as keyof typeof PRIORITY];
                return (
                  <span
                    key={p.key} className={`group relative h-full hover:brightness-125 ${i === all.length - 1 ? 'rounded-r' : ''}`} style={{ width: `${p.points}%`, background: def?.color ?? '#8496A6' }}
                  >
                    <span role="tooltip" className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden whitespace-nowrap rounded-md border border-[#35526B] bg-deep px-2 py-1 text-xs group-hover:block">
                      <strong className="tabular">{num(p.points, 1)}</strong> <span className="text-muted">{def?.label ?? p.key}</span>
                    </span>
                  </span>
                );
              })}
            </span>
            <span className="tabular text-right font-semibold">{num(c.score!.total)}</span>
          </li>
        ))}
      </ul>
      {components.length > 0 && (
        <div className="scrollbar-thin relative mt-4 overflow-x-auto">
          <table className="ops-table">
            <caption className="pb-1 text-left text-muted">How {focus.label} reaches {num(focus.score!.total)} of 100</caption>
            <thead><tr><th scope="col">Priority</th><th scope="col">Weight</th><th scope="col">Points</th><th scope="col">Basis</th></tr></thead>
            <tbody>
              {components.map((c, i) => (
                <tr key={c.key}>
                  <th scope="row">{PRIORITY[c.key]?.label ?? c.key}</th>
                  <td>{percent(shares[i])}</td>
                  <td>{num(points.find((p) => p.key === c.key)?.points, 1)}</td>
                  <td className="min-w-48">{c.detail ?? (c.value === null ? 'Not available, left out of the score' : '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
