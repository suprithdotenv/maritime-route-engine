import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProfileChart } from '../../ops/charts/ProfileChart';
import { ScoreChart } from '../../ops/charts/ScoreChart';
import type { Plan } from '../../ops/api/types';
import { ErrorNote, SourceList } from '../../ops/ui/kit';
import { ApiError } from '../../services/api';
import { CandidateTable, ModelNotes, PlanNotices, Recommendation } from '../../ops/voyage/PlanReport';
import { degradedPlan, happyPlan, noRecommendationPlan } from './fixture';

/** Visible text of everything the plan page shows apart from the map. */
function text(plan: Plan): string {
  const c = plan.candidates[0];
  const html = renderToStaticMarkup(
    <>
      <PlanNotices plan={plan} /><Recommendation plan={plan} />
      <CandidateTable plan={plan} focusId={c.id} selectedId={null} onFocus={() => {}} />
      <ProfileChart candidate={c} active={0} onActive={() => {}} missing={{ risk: 'RISK-REASON', weather: 'WEATHER-REASON' }} />
      <ScoreChart plan={plan} focus={c} /><SourceList sources={plan.sources} /><ModelNotes plan={plan} />
    </>,
  );
  return html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
}

describe('plan page', () => {
  it('shows recommendation, ranges, limits, sources and the synthetic-model notice', () => {
    const t = text(happyPlan());
    expect(t).toContain('Recommended route');
    expect(t).toContain('Medium confidence');
    expect(t).toContain('1,420 t (1,278–1,605)');
    expect(t).toMatch(/High 5\d \(\d\d–\d\d\)/);
    expect(t).toContain('Not feasible');
    expect(t).toContain('draft 15.5 m is over the 12.0 m limit');
    expect(t).toContain('models trained on synthetic data');
    expect(t).toContain('The master decides the route');
    for (const s of ['Live', 'Cached', 'Historical', 'Synthetic']) expect(t).toContain(s);
    expect(t).not.toContain('made with missing inputs');
  });

  it('names what is missing and why when inputs are down', () => {
    const t = text(degradedPlan());
    expect(t).toContain('This plan was made with missing inputs');
    expect(t).toContain('The forecast provider timed out');
    expect(t).toContain('The prediction service is offline');
    expect(t).toContain('Risk not available. RISK-REASON');
    expect(t).toContain('Waves and wind not available. WEATHER-REASON');
    expect(t).toContain('without weather');
    expect(t).toContain('Cost needs a fuel estimate.');
    expect(t).toContain('Low confidence');
    expect(t).not.toMatch(/NaN|undefined|null|\b0\.0 m\b|\$0/);
  });

  it('does not present any route as recommended when there is none', () => {
    const t = text(noRecommendationPlan());
    expect(t).toContain('No route recommended');
    expect(t).toContain('Every route breaks a vessel limit');
    expect(t).not.toMatch(/Recommended( route|\s·)/);
  });

  it('names the rejected fields of a validation error', () => {
    const e = new ApiError(400, 'VALIDATION_ERROR', 'must be later', { fields: { departureTime: 'must be later' } });
    expect(renderToStaticMarkup(<ErrorNote error={e} />).replace(/<[^>]+>/g, '')).toContain('Departure time: must be later');
  });

  it('renders a plan without candidates', () => {
    const p = { ...noRecommendationPlan(), candidates: [] };
    expect(renderToStaticMarkup(<Recommendation plan={p} />)).toContain('No route recommended');
  });
});
