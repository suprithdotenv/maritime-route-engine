import { describe, expect, it } from 'vitest';
import { buildTrack, haversineKm, pointAlongRoute, trackPosition, wrapLon } from '../lib/geo';

describe('geo helpers', () => {
  it('haversine distance of one degree of longitude at the equator', () => {
    expect(haversineKm([0, 0], [1, 0])).toBeGreaterThan(110);
    expect(haversineKm([0, 0], [1, 0])).toBeLessThan(112);
  });
  it('wraps longitudes across the antimeridian', () => {
    expect(wrapLon(190)).toBeCloseTo(-170);
    expect(wrapLon(-190)).toBeCloseTo(170);
  });
  it('point along a route stays on the route endpoints', () => {
    const coords: [number, number][] = [[0, 0], [10, 0]];
    expect(pointAlongRoute(coords, 0)).toMatchObject({ lon: 0, lat: 0 });
    expect(pointAlongRoute(coords, 1)?.lon).toBeCloseTo(10);
    expect(pointAlongRoute(coords, 0.5)?.lon).toBeCloseTo(5, 0);
  });
  it('track position interpolates by distance', () => {
    const t = buildTrack([[0, 0], [1, 0], [2, 0]]);
    const mid = trackPosition(t, haversineKm([0, 0], [1, 0]));
    expect(mid.pos.lon).toBeCloseTo(1, 3);
  });
});
