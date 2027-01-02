import type { Position } from '../../types';
import { unwrap } from '../../lib/geo';
import type { Segment } from '../api/types';

/** Shift a longitude by whole turns to lie within half a turn of `ref`. */
export const nearLon = (lon: number, ref: number) => lon + Math.round((ref - lon) / 360) * 360;

/** Segment lines made continuous with each other, so a route across the antimeridian stays in one piece. */
export function continuousSegments(segments: Segment[], firstLon?: number): Position[][] {
  let ref = firstLon ?? segments[0]?.start[0] ?? 0;
  return segments.map((s) => {
    const raw = s.coordinates?.length >= 2 ? s.coordinates : [s.start, s.end];
    const line = unwrap(raw);
    const shift = nearLon(line[0][0], ref) - line[0][0];
    const out = line.map(([x, y]): Position => [x + shift, y]);
    ref = out[out.length - 1][0];
    return out;
  });
}

/** Where to put each line's name: its point farthest from the other lines, so names of routes that share water do not collide. */
export function labelPoints(lines: Position[][]): (Position | null)[] {
  const thin = (l: Position[], n: number) => (l.length <= n ? l : Array.from({ length: n }, (_, i) => l[Math.round((i * (l.length - 1)) / (n - 1))]));
  const drawn = lines.map((l) => thin(unwrap(l), 120));
  return drawn.map((line, i) => {
    if (!line.length) return null;
    const others = drawn.flatMap((l, j) => (j === i ? [] : l));
    if (!others.length) return line[Math.floor(line.length / 2)];
    let best = line[0];
    let far = -1;
    for (const p of line) {
      const d = Math.min(...others.map((o) => (nearLon(o[0], p[0]) - p[0]) ** 2 + (o[1] - p[1]) ** 2));
      if (d > far) { far = d; best = p; }
    }
    return best;
  });
}

/** Cumulative distance at the start of each segment, plus the total at the end. */
export function distances(segments: Segment[]): number[] {
  const out = [0];
  for (const s of segments) out.push(out[out.length - 1] + s.distanceNm);
  return out;
}
