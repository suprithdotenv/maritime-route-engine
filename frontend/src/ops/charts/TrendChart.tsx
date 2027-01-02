import { useEffect, useMemo, useRef, useState } from 'react';
import type { MonitoringSnapshot } from '../api/types';
import { RISK, riskClassOf } from '../lib/classify';
import { metres, num, utc, utcDate } from '../lib/format';

const H = 150;
const TOP = 10;
const LEFT = 30;
const RIGHT = 12;
const BOTTOM = 24;

/** Risk of the remaining route at each check. The table below it carries every value. */
export function TrendChart({ snapshots }: { snapshots: MonitoringSnapshot[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const data = useMemo(() => snapshots.filter((s) => s.riskScore !== null).sort((a, b) => a.at.localeCompare(b.at)), [snapshots]);
  const [picked, setPicked] = useState<number | null>(null);
  if (data.length < 2) return <p className="text-muted">{data.length ? 'The trend appears after a second check.' : 'Risk is not available for these checks.'}</p>;

  const active = Math.min(picked ?? data.length - 1, data.length - 1);
  const t0 = Date.parse(data[0].at);
  const span = Math.max(1, Date.parse(data[data.length - 1].at) - t0);
  const x = (s: MonitoringSnapshot) => LEFT + ((Date.parse(s.at) - t0) / span) * (width - LEFT - RIGHT);
  const y = (v: number) => TOP + (1 - v / 100) * (H - TOP - BOTTOM);
  const s = data[active];
  const c = riskClassOf(s.riskScore)!;
  const text = `${utc(s.at)}: risk ${RISK[c].label} ${num(s.riskScore)}, highest waves ${metres(s.maxWaveHeightM)}`;
  const nearest = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setPicked(data.reduce((b, d, i) => (Math.abs(x(d) - px) < Math.abs(x(data[b]) - px) ? i : b), 0));
  };
  return (
    <div>
      <p className="tabular mb-1"><span className="font-medium">Risk ahead, 0–100.</span> <span className="text-muted">{text}</span></p>
      <div ref={box}>
        <svg
          width={width} height={H} viewBox={`0 0 ${width} ${H}`} className="block max-w-full touch-pan-y" role="slider" tabIndex={0} aria-label="Risk ahead at each check"
          aria-valuemin={1} aria-valuemax={data.length} aria-valuenow={active + 1} aria-valuetext={text} onPointerMove={nearest} onPointerDown={nearest}
          onKeyDown={(e) => {
            const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
            if (d) { e.preventDefault(); setPicked(Math.max(0, Math.min(data.length - 1, active + d))); }
          }}
        >
          {[0, 25, 50, 75, 100].map((v) => (
            <g key={v}><line x1={LEFT} x2={width - RIGHT} y1={y(v)} y2={y(v)} stroke={v ? '#1D3A54' : '#35526B'} /><text x={LEFT - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#8FA6B8">{v}</text></g>
          ))}
          <line x1={x(s)} x2={x(s)} y1={TOP} y2={H - BOTTOM} stroke="#8FA6B8" />
          <polyline points={data.map((d) => `${x(d)},${y(d.riskScore!)}`).join(' ')} fill="none" stroke="#4C93DB" strokeWidth="2" strokeLinejoin="round" />
          {(data.length <= 30 ? data : [s]).map((d) => <circle key={d.id} cx={x(d)} cy={y(d.riskScore!)} r={d === s ? 5.5 : 4} fill="#4C93DB" stroke="#071421" strokeWidth="2" />)}
          <text x={LEFT} y={H - 6} fontSize="11" fill="#8FA6B8">{utcDate(data[0].at)}</text>
          <text x={width - RIGHT} y={H - 6} textAnchor="end" fontSize="11" fill="#8FA6B8">{utcDate(data[data.length - 1].at)}</text>
        </svg>
      </div>
    </div>
  );
}
