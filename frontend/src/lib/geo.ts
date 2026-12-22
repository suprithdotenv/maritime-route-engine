import type { LonLat, Position } from '../types';

const R_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function haversineKm(a: Position, b: Position): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Great-circle interpolation between two [lon, lat] points (antimeridian-safe). */
function interpolate(a: Position, b: Position, f: number): Position {
  const [l1, p1] = [rad(a[0]), rad(a[1])];
  const [l2, p2] = [rad(b[0]), rad(b[1])];
  const d = haversineKm(a, b) / R_KM;
  if (d < 1e-12) return [a[0], a[1]];
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
  const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
  const z = A * Math.sin(p1) + B * Math.sin(p2);
  return [deg(Math.atan2(y, x)), deg(Math.atan2(z, Math.sqrt(x * x + y * y)))];
}

/** Point at `fraction` (0..1) of the route's geodesic length. */
export function pointAlongRoute(coords: Position[], fraction: number): LonLat | null {
  if (coords.length === 0) return null;
  if (coords.length === 1) return { lon: coords[0][0], lat: coords[0][1] };
  const seg = coords.slice(1).map((p, i) => haversineKm(coords[i], p));
  const total = seg.reduce((s, d) => s + d, 0);
  let target = Math.max(0, Math.min(1, fraction)) * total;
  for (let i = 0; i < seg.length; i++) {
    if (target <= seg[i] || i === seg.length - 1) {
      const f = seg[i] > 0 ? Math.min(1, target / seg[i]) : 0;
      const [lon, lat] = interpolate(coords[i], coords[i + 1], f);
      return { lon: round4(lon), lat: round4(lat) };
    }
    target -= seg[i];
  }
  return null;
}

export const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** Normalise a longitude into [-180, 180]. */
export function wrapLon(lon: number): number {
  const w = ((((lon + 180) % 360) + 360) % 360) - 180;
  return w === -180 && lon > 0 ? 180 : w;
}

export const fmtCoord = (p: LonLat | Position) => {
  const [lon, lat] = Array.isArray(p) ? p : [p.lon, p.lat];
  return `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`;
};

/** Initial great-circle bearing a→b in degrees (0 = north, clockwise). */
export function bearingDeg(a: Position, b: Position): number {
  const [l1, p1, l2, p2] = [rad(a[0]), rad(a[1]), rad(b[0]), rad(b[1])];
  const y = Math.sin(l2 - l1) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(l2 - l1);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point `km` kilometres from `p` on initial bearing `brg` (degrees). */
export function destinationPoint(p: LonLat, brg: number, km: number): LonLat {
  const d = km / R_KM;
  const t = rad(brg);
  const p1 = rad(p.lat);
  const l1 = rad(p.lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lon: wrapLon(deg(l2)), lat: deg(p2) };
}

/**
 * Route prepared for along-track interpolation. Longitudes are "unwrapped" (consecutive
 * points never jump more than 180°) so segments crossing the antimeridian interpolate the short way.
 */
export interface TrackModel {
  pts: Position[]; // unwrapped
  cum: number[]; // cumulative km at each vertex
  totalKm: number;
}

export function buildTrack(coords: Position[]): TrackModel {
  const pts: Position[] = [];
  coords.forEach((c, i) => {
    if (i === 0) {
      pts.push([c[0], c[1]]);
      return;
    }
    const prev = pts[i - 1][0];
    let lon = c[0];
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    pts.push([lon, c[1]]);
  });
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversineKm(pts[i - 1], pts[i]));
  return { pts, cum, totalKm: cum[cum.length - 1] ?? 0 };
}

/** Index of the segment containing along-track distance `km` (binary search). */
export function segmentAt(t: TrackModel, km: number): number {
  let lo = 0;
  let hi = t.cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t.cum[mid] <= km) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Position (wrapped to ±180) and course over ground at along-track distance `km`. */
export function trackPosition(t: TrackModel, km: number): { pos: LonLat; course: number } {
  if (t.pts.length === 0) return { pos: { lon: 0, lat: 0 }, course: 0 };
  if (t.pts.length === 1) return { pos: { lon: wrapLon(t.pts[0][0]), lat: t.pts[0][1] }, course: 0 };
  const k = Math.max(0, Math.min(t.totalKm, km));
  const i = Math.min(segmentAt(t, k), t.pts.length - 2);
  const a = t.pts[i];
  const b = t.pts[i + 1];
  const seg = t.cum[i + 1] - t.cum[i];
  const f = seg > 0 ? (k - t.cum[i]) / seg : 0;
  const lon = a[0] + (b[0] - a[0]) * f; // pieces are ≤ 20 km, linear interpolation is adequate
  const lat = a[1] + (b[1] - a[1]) * f;
  return { pos: { lon: wrapLon(lon), lat }, course: bearingDeg(a, b) };
}

/** Make consecutive longitudes continuous (no jump over 180°), so lines crossing the antimeridian draw the short way. */
export function unwrap(pts: Position[]): Position[] {
  if (!pts.length) return [];
  const out: Position[] = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < pts.length; i++) {
    let lon = pts[i][0];
    const prev = out[i - 1][0];
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    out.push([lon, pts[i][1]]);
  }
  return out;
}
