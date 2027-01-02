import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlanCandidate, Segment } from '../api/types';
import { METRICS, RISK_ORDER, RISK } from '../lib/classify';
import { metres, nm, num, toKn, utc, windKn } from '../lib/format';
import { distances } from '../lib/route';

const LEFT = 34;
const RIGHT = 10;
const PLOT = 64;
const TITLE = 30;
const AXIS = 24;
const BLUE = '#4C93DB';

interface Row {
  key: 'risk' | 'wave' | 'wind';
  title: string;
  value: (s: Segment) => number | null;
  max: number;
  ticks: number[];
}

/** Round axis maximum and its half, at least `floor`. */
function niceMax(values: (number | null)[], floor: number, step: number): number {
  const m = Math.max(floor, ...values.filter((v): v is number => v !== null));
  return Math.ceil(m / step) * step;
}

function axisTicks(total: number, width: number): number[] {
  const rough = total / Math.max(2, Math.floor(width / 110));
  const p = 10 ** Math.floor(Math.log10(Math.max(rough, 1)));
  const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= rough) ?? p * 10;
  return Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => i * step);
}

const valueText = (s: Segment, i: number, from: number, to: number) =>
  `Segment ${i + 1}, ${num(from)} to ${num(to)} nautical miles. Risk ${METRICS.risk.bin(s).label} ${num(s.riskScore)}. Waves ${metres(s.conditions?.waveHeightM)}. Wind ${windKn(s.conditions?.windSpeedMs)}.`;

/** Risk, wave height and wind against distance sailed: three rows, one x-axis, one cursor shared with the map. */
export function ProfileChart({ candidate, active, onActive, missing }: {
  candidate: PlanCandidate; active: number; onActive: (i: number) => void; missing: { risk: string; weather: string };
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const segments = candidate.segments;
  const cum = useMemo(() => distances(segments), [segments]);
  const total = cum[cum.length - 1] || 1;
  const x = (d: number) => LEFT + (d / total) * (width - LEFT - RIGHT);

  const rows = useMemo<Row[]>(() => {
    const wave = (s: Segment) => s.conditions?.waveHeightM ?? null;
    const wind = (s: Segment) => toKn(s.conditions?.windSpeedMs);
    const waveMax = niceMax(segments.map(wave), 2, 2);
    const windMax = niceMax(segments.map(wind), 20, 10);
    return [
      { key: 'risk', title: 'Risk score', value: (s) => s.riskScore, max: 100, ticks: [25, 50, 75] },
      { key: 'wave', title: 'Wave height, m', value: wave, max: waveMax, ticks: [waveMax / 2, waveMax] },
      { key: 'wind', title: 'Wind speed, kn', value: wind, max: windMax, ticks: [windMax / 2, windMax] },
    ];
  }, [segments]);

  const empty = (r: Row) => segments.every((s) => r.value(s) === null);
  const shown = rows.filter((r) => !empty(r));
  const gone = rows.filter(empty);
  const height = shown.length * (TITLE + PLOT) + AXIS;

  const step = (key: string) => {
    const big = Math.max(1, Math.round(segments.length / 10));
    const to = { ArrowRight: active + 1, ArrowUp: active + 1, ArrowLeft: active - 1, ArrowDown: active - 1, PageUp: active + big, PageDown: active - big, Home: 0, End: segments.length - 1 }[key];
    return to === undefined ? null : Math.max(0, Math.min(segments.length - 1, to));
  };
  const fromPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const d = ((e.clientX - r.left - LEFT) / (width - LEFT - RIGHT)) * total;
    let i = 0;
    while (i < segments.length - 1 && cum[i + 1] <= d) i++;
    onActive(i);
  };

  if (!segments.length) return <p className="text-muted">This route has no segment data.</p>;
  const s = segments[active];
  return (
    <div>
      <div ref={box}>
        {shown.length > 0 && (
          <svg
            width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full cursor-crosshair touch-pan-y rounded"
            role="slider" tabIndex={0} aria-label={`Conditions along route ${candidate.label}`} aria-valuemin={1} aria-valuemax={segments.length} aria-valuenow={active + 1}
            aria-valuetext={s ? valueText(s, active, cum[active], cum[active + 1]) : undefined}
            onPointerMove={fromPointer} onPointerDown={fromPointer}
            onKeyDown={(e) => {
              const to = step(e.key);
              if (to !== null) { e.preventDefault(); onActive(to); }
            }}
          >
            {shown.map((r, ri) => {
              const top = ri * (TITLE + PLOT) + TITLE;
              const y = (v: number) => top + PLOT - (Math.min(v, r.max) / r.max) * PLOT;
              // One step path per run of known values; gaps stay gaps.
              let path = '';
              let open = false;
              segments.forEach((g, i) => {
                const v = r.value(g);
                if (v === null) { open = false; return; }
                path += `${open ? 'L' : 'M'}${x(cum[i]).toFixed(1)} ${y(v).toFixed(1)}H${x(cum[i + 1]).toFixed(1)}`;
                open = true;
              });
              return (
                <g key={r.key}>
                  <text x={0} y={top - 13} fill="#A9BDCC" fontSize="12">{r.title}</text>
                  {r.ticks.map((t) => (
                    <g key={t}>
                      <line x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} stroke="#1D3A54" />
                      <text x={LEFT - 6} y={y(t) + 4} textAnchor="end" fill="#8FA6B8" fontSize="11" className="tabular">{num(t, t % 1 ? 1 : 0)}</text>
                    </g>
                  ))}
                  {segments.map((g, i) => {
                    const v = r.value(g);
                    const w = Math.max(0.5, x(cum[i + 1]) - x(cum[i]));
                    if (v === null) return <rect key={i} x={x(cum[i])} y={top} width={w} height={PLOT} fill="#8496A6" opacity={0.14} />;
                    const color = r.key === 'risk' ? METRICS.risk.bin(g).color : BLUE;
                    return (
                      <g key={i}>
                        <rect x={x(cum[i])} y={y(v)} width={w} height={top + PLOT - y(v)} fill={color} opacity={r.key === 'risk' ? 0.32 : 0.14} />
                        {r.key === 'risk' && <rect x={x(cum[i])} y={y(v) - 1} width={w} height={2.5} fill={color} />}
                      </g>
                    );
                  })}
                  {r.key !== 'risk' && <path d={path} fill="none" stroke={BLUE} strokeWidth="2" strokeLinejoin="round" />}
                  <line x1={LEFT} x2={width - RIGHT} y1={top + PLOT} y2={top + PLOT} stroke="#35526B" />
                </g>
              );
            })}
            {axisTicks(total, width).map((t) => (
              <text key={t} x={x(t)} y={height - 7} textAnchor={t === 0 ? 'start' : x(t) > width - 40 ? 'end' : 'middle'} fill="#8FA6B8" fontSize="11" className="tabular">{t === 0 ? '0 nm' : num(t)}</text>
            ))}
            {s && (
              <g pointerEvents="none">
                <rect x={x(cum[active])} y={TITLE} width={Math.max(2, x(cum[active + 1]) - x(cum[active]))} height={height - TITLE - AXIS} fill="#E8F0F6" opacity={0.1} />
                <line x1={(x(cum[active]) + x(cum[active + 1])) / 2} x2={(x(cum[active]) + x(cum[active + 1])) / 2} y1={TITLE} y2={height - AXIS} stroke="#E8F0F6" />
              </g>
            )}
          </svg>
        )}
      </div>
      {shown.some((r) => r.key === 'risk') && (
        <ul className="mt-1 flex flex-wrap gap-x-4 text-[0.8125rem] text-muted" aria-label="Risk classes">
          {RISK_ORDER.map((c, i) => <li key={c} className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: RISK[c].color }} aria-hidden="true" />{RISK[c].label} {['0–24', '25–49', '50–74', '75–100'][i]}</li>)}
        </ul>
      )}
      {gone.some((r) => r.key === 'risk') && <p className="mt-2 text-muted">Risk not available. {missing.risk}</p>}
      {gone.some((r) => r.key !== 'risk') && (
        <p className="mt-2 text-muted">{gone.some((r) => r.key === 'wave') ? (gone.some((r) => r.key === 'wind') ? 'Waves and wind' : 'Waves') : 'Wind'} not available. {missing.weather}</p>
      )}
    </div>
  );
}

/** The same data as a table, for reading values and for screen readers. */
export function SegmentTable({ candidate }: { candidate: PlanCandidate }) {
  const [open, setOpen] = useState(false);
  const cum = useMemo(() => distances(candidate.segments), [candidate]);
  return (
    <details className="mt-3" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-muted hover:text-ink">All {candidate.segments.length} segments as a table</summary>
      {open && (
        <div className="scrollbar-thin mt-2 max-h-80 overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Segment table">
          <table className="ops-table whitespace-nowrap">
            <thead className="sticky top-0 bg-panel"><tr>{['Segment', 'From', 'Passing', 'Risk', 'Waves', 'Wind', 'Security', 'Fuel'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>
              {candidate.segments.map((s, i) => (
                <tr key={s.index}>
                  <th scope="row">{i + 1}</th><td>{nm(cum[i])}</td><td>{utc(s.eta)}</td>
                  <td>{s.riskScore === null ? 'Not available' : `${METRICS.risk.bin(s).label} ${num(s.riskScore)}`}</td>
                  <td>{METRICS.wave.text(s)}</td><td>{METRICS.wind.text(s)}</td><td>{METRICS.security.text(s)}</td><td>{num(s.fuelT, 1, 't')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
