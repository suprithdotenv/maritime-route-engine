export const fmtKm = (km: number) => `${km.toLocaleString(undefined, { maximumFractionDigits: 0 })} km`;
export const fmtNm = (nm: number) => `${nm.toLocaleString(undefined, { maximumFractionDigits: 0 })} nm`;

export const fmtSigned = (v: number, unit: string, digits = 0) =>
  `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: digits })} ${unit}`;

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** <input type="datetime-local"> value -> ISO 8601 with timezone, or null when empty. */
export function localInputToIso(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Distinct, colour-blind-friendly-ish colours for up to three candidates (rank order). */
export const CANDIDATE_COLORS = ['#06b6d4', '#f59e0b', '#c084fc'];
export const candidateColor = (index: number) => CANDIDATE_COLORS[index % CANDIDATE_COLORS.length];
