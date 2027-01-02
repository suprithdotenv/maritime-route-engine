import { METRICS, NO_DATA, type MetricId } from '../lib/classify';

/** Colour key for the segment metric; labels and line thickness repeat what the colour says. */
export function MetricLegend({ metric, hasMissing }: { metric: MetricId; hasMissing: boolean }) {
  const bins = METRICS[metric].bins;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-muted" aria-label={`${METRICS[metric].label} colours`}>
      {[...bins, ...(hasMissing ? [NO_DATA] : [])].map((b) => (
        <li key={b.label} className="flex items-center gap-1.5"><span className="inline-block w-5 rounded-full" style={{ background: b.color, height: b.width }} aria-hidden="true" />{b.label}</li>
      ))}
    </ul>
  );
}
