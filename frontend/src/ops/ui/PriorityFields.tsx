import { useId } from 'react';
import type { Priorities } from '../api/types';
import { PRIORITY, PRIORITY_KEYS } from '../lib/labels';

/** Four sliders. Only their proportions matter, so each shows its share of the total. */
export function PriorityFields({ value, onChange, disabled }: { value: Priorities; onChange: (p: Priorities) => void; disabled?: boolean }) {
  const id = useId();
  const sum = PRIORITY_KEYS.reduce((t, k) => t + value[k], 0);
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <legend className="sr-only">Priorities</legend>
      {PRIORITY_KEYS.map((k) => (
        <div key={k}>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`${id}-${k}`} className="font-medium">{PRIORITY[k].label}</label>
            <span className="tabular text-muted">{sum ? Math.round((value[k] / sum) * 100) : 0}%</span>
          </div>
          <input
            id={`${id}-${k}`} type="range" min={0} max={100} step={5} value={value[k]} className="block h-7 w-full" aria-describedby={`${id}-${k}-h`}
            onChange={(e) => onChange({ ...value, [k]: Number(e.target.value) })}
          />
          <p id={`${id}-${k}-h`} className="-mt-0.5 text-[0.8125rem] text-muted">{PRIORITY[k].hint}</p>
        </div>
      ))}
      {sum === 0 && <p role="alert" className="text-danger">Set at least one priority above zero.</p>}
    </fieldset>
  );
}
