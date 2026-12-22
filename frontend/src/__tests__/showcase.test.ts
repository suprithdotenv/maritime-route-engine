import { describe, expect, it } from 'vitest';
import showcase from '../data/showcase-routes.json';
import { unwrap } from '../lib/geo';
import type { Position } from '../types';

describe('showcase routes', () => {
  it('draw without antimeridian jumps once unwrapped (LA → Tokyo crosses 180°)', () => {
    for (const r of showcase.routes) {
      const pts = unwrap(r.coordinates as Position[]);
      for (let i = 1; i < pts.length; i++) expect(Math.abs(pts[i][0] - pts[i - 1][0])).toBeLessThanOrEqual(180);
    }
  });

  it('includes at least one route that crosses the antimeridian (so the test above is meaningful)', () => {
    const crosses = showcase.routes.some((r) => (r.coordinates as Position[]).some((p, i, a) => i > 0 && Math.abs(p[0] - a[i - 1][0]) > 180));
    expect(crosses).toBe(true);
  });
});
