// What a value means on the map and in the charts: class, colour and name always travel together.
import type { DataSource, Plan, PlanCandidate, RiskClass, Segment } from '../api/types';
import { metres, num, toKn, windKn } from './format';

export type MetricId = 'risk' | 'wave' | 'wind' | 'security';

export interface Bin {
  label: string;
  color: string;
  /** Map line width: more severe is also thicker, so colour is not the only cue. */
  width: number;
}

export const NO_DATA: Bin = { label: 'Not available', color: '#8496A6', width: 3 };

export const RISK_ORDER: RiskClass[] = ['LOW', 'MODERATE', 'HIGH', 'SEVERE'];
export const RISK: Record<RiskClass, Bin> = {
  LOW: { label: 'Low', color: '#3FAE97', width: 4 },
  MODERATE: { label: 'Moderate', color: '#F0D878', width: 5 },
  HIGH: { label: 'High', color: '#EC6F2C', width: 6.5 },
  SEVERE: { label: 'Severe', color: '#D93A78', width: 8 },
};

/** Same limits as the risk service: below 25 low, below 50 moderate, below 75 high. */
export function riskClassOf(score: number | null | undefined): RiskClass | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  if (score < 25) return 'LOW';
  if (score < 50) return 'MODERATE';
  return score < 75 ? 'HIGH' : 'SEVERE';
}

const RAMP = ['#2F6FB3', '#4C93DB', '#82B8EF', '#BBD9F8', '#F2F8FF'];
const ramp = (labels: string[]): Bin[] => labels.map((label, i) => ({ label, color: RAMP[i], width: 4 + i }));

// Sea state steps (WMO code 3700) and Beaufort groups.
const WAVE_LIMITS = [1.25, 2.5, 4, 6];
const WAVE_BINS = ramp(['Under 1.25 m', '1.25–2.5 m', '2.5–4 m', '4–6 m', 'Over 6 m']);
const WIND_LIMITS = [17, 22, 34, 48];
const WIND_BINS = ramp(['Under 17 kn', '17–22 kn', '22–34 kn', '34–48 kn (gale)', 'Over 48 kn (storm)']);

const SECURITY_COLORS = ['#5F8FA8', '#3FAE97', '#F0D878', '#EC6F2C', '#D93A78'];
export const SECURITY: Bin[] = SECURITY_COLORS.map((color, i) => ({ label: i === 0 ? 'No listed area' : `Level ${i} of 4`, color, width: 4 + i }));
export const securityBin = (level: number | null | undefined): Bin =>
  level === null || level === undefined ? NO_DATA : SECURITY[Math.max(0, Math.min(4, Math.round(level)))];

const pick = (v: number | null | undefined, limits: number[], bins: Bin[]): Bin => {
  if (v === null || v === undefined) return NO_DATA;
  const i = limits.findIndex((l) => v < l);
  return bins[i === -1 ? bins.length - 1 : i];
};

export const METRICS: Record<MetricId, { label: string; bins: Bin[]; bin: (s: Segment) => Bin; text: (s: Segment) => string }> = {
  risk: {
    label: 'Risk', bins: RISK_ORDER.map((c) => RISK[c]),
    bin: (s) => {
      const c = s.riskClassification ?? riskClassOf(s.riskScore);
      return c ? RISK[c] : NO_DATA;
    },
    text: (s) => num(s.riskScore),
  },
  wave: { label: 'Waves', bins: WAVE_BINS, bin: (s) => pick(s.conditions?.waveHeightM, WAVE_LIMITS, WAVE_BINS), text: (s) => metres(s.conditions?.waveHeightM) },
  wind: { label: 'Wind', bins: WIND_BINS, bin: (s) => pick(toKn(s.conditions?.windSpeedMs), WIND_LIMITS, WIND_BINS), text: (s) => windKn(s.conditions?.windSpeedMs) },
  security: { label: 'Security', bins: SECURITY, bin: (s) => securityBin(s.securityLevel), text: (s) => securityBin(s.securityLevel).label },
};

const source = (plan: Plan, kind: DataSource['kind']) => plan.sources.find((s) => s.kind === kind);

/** Why a value is missing, in words, from the plan's own source list. */
export function missingReason(plan: Plan, what: 'risk' | 'weather' | 'fuel' | 'cost', c?: PlanCandidate): string {
  if (what === 'cost') return c && !c.fuel ? 'Cost needs a fuel estimate.' : 'Cost needs a fuel price or a daily operating cost.';
  const s = source(plan, what === 'risk' ? 'RISK_MODEL' : what === 'fuel' ? 'FUEL_MODEL' : 'WEATHER_OCEAN');
  if (s?.note && s.status === 'UNAVAILABLE') return s.note;
  if (what === 'risk') return 'The risk model did not answer for this plan.';
  if (what === 'fuel') return 'The fuel model did not answer, or the vessel has no reference speed and consumption.';
  return s && s.status !== 'UNAVAILABLE' ? 'The forecast does not cover this route.' : 'The weather service did not answer for this plan.';
}

/** Score contributions in points of the 0–100 total, whether they arrive as points or as fractions. */
export function scorePoints(c: PlanCandidate): { key: string; points: number }[] {
  const parts = (c.score?.components ?? []).filter((x) => x.contribution !== null);
  const sum = parts.reduce((t, x) => t + x.contribution!, 0);
  const k = c.score && sum <= 1.01 && c.score.total > 1.5 ? 100 : 1;
  return parts.map((x) => ({ key: x.key, points: x.contribution! * k }));
}

/** Weights as shares of the whole, for integers (0–100) and fractions alike. */
export function weightShares<T extends { weight: number }>(components: T[]): number[] {
  const sum = components.reduce((t, c) => t + c.weight, 0);
  return components.map((c) => (sum > 0 ? c.weight / sum : 0));
}
