// Formatting for the operations workspace. Every function accepts null and says so; zero stays zero.
export const NA = 'Not available';
const KN_PER_MS = 1.943844;

type N = number | null | undefined;
const has = (v: N): v is number => typeof v === 'number' && Number.isFinite(v);

export const num = (v: N, digits = 0, unit = ''): string =>
  has(v) ? `${v.toLocaleString('en-GB', { maximumFractionDigits: digits, minimumFractionDigits: digits })}${unit ? ` ${unit}` : ''}` : NA;

export const nm = (v: N) => num(v, 0, 'nm');
export const tonnes = (v: N) => num(v, has(v) && Math.abs(v) < 10 ? 1 : 0, 't');
export const metres = (v: N) => num(v, 1, 'm');
export const usd = (v: N) => (has(v) ? `$${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}` : NA);
export const toKn = (ms: N): number | null => (has(ms) ? ms * KN_PER_MS : null);
/** Wind and current arrive in m/s and are shown in knots. */
export const windKn = (ms: N) => num(toKn(ms), 0, 'kn');
export const currentKn = (ms: N) => num(toKn(ms), 1, 'kn');
export const visibility = (m: N) => (has(m) ? num(m / 1852, m < 18520 ? 1 : 0, 'nm') : NA);
export const percent = (fraction: N) => (has(fraction) ? `${Math.round(fraction * 100)}%` : NA);
export const bearing = (d: N) => (has(d) ? `${String(Math.round(d) % 360).padStart(3, '0')}°` : NA);

export function duration(hours: N): string {
  if (!has(hours)) return NA;
  const total = Math.round(hours);
  const d = Math.floor(total / 24);
  return d ? `${d} d ${total % 24} h` : `${total} h`;
}

/** "412 t (380–450)"; the range is dropped only when the source gave none. */
export function withRange(value: N, low: N, high: N, digits = 0, unit = ''): string {
  if (!has(value)) return NA;
  return has(low) && has(high) ? `${num(value, digits, unit)} (${num(low, digits)}–${num(high, digits)})` : num(value, digits, unit);
}

const UTC: Intl.DateTimeFormatOptions = { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false };

/** All operational times are UTC. The year appears only when it is not the current one. */
export function utc(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return NA;
  const year = d.getUTCFullYear() === new Date().getUTCFullYear() ? {} : { year: 'numeric' as const };
  return `${d.toLocaleString('en-GB', { ...UTC, ...year })} UTC`;
}

export function utcDate(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return NA;
  return d.toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
}

export function age(iso: string | null | undefined, now = Date.now()): string | null {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (Number.isNaN(t)) return null;
  const min = Math.round((now - t) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

/** Time until departure, or how long ago it passed. */
export function untilDeparture(iso: string, now = Date.now()): string {
  const h = (new Date(iso).getTime() - now) / 3_600_000;
  if (Number.isNaN(h)) return NA;
  return h >= 0 ? `in ${duration(h)}` : `departure time passed ${duration(-h)} ago`;
}

/** ISO time to the value of a datetime-local input, in UTC; and back. */
export const isoToUtcInput = (iso: string | null | undefined) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 16) : '');
export function utcInputToIso(v: string): string | null {
  const d = new Date(`${v}Z`);
  return v && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

/** Number input text to a number; empty gives null, anything else invalid gives NaN. */
export const parseNum = (s: string): number | null => (s.trim() === '' ? null : Number(s.replace(',', '.')));
