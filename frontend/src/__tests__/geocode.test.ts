import { describe, expect, it } from 'vitest';
import { parseCoordinates } from '../services/geocode';

describe('parseCoordinates', () => {
  it('reads "lat, lon" decimal pairs', () => {
    expect(parseCoordinates('35.9, 14.5')).toEqual({ lat: 35.9, lon: 14.5 });
    expect(parseCoordinates('-33.9 18.42')).toEqual({ lat: -33.9, lon: 18.42 });
  });

  it('reads hemisphere letters in either order', () => {
    expect(parseCoordinates('1.26N 103.85E')).toEqual({ lat: 1.26, lon: 103.85 });
    expect(parseCoordinates('40.7° N, 74.0° W')).toEqual({ lat: 40.7, lon: -74 });
    expect(parseCoordinates('74W 40.7N')).toEqual({ lat: 40.7, lon: -74 });
    expect(parseCoordinates('33.9s 18.4e')).toEqual({ lat: -33.9, lon: 18.4 });
  });

  it('rejects out-of-range values and non-coordinates', () => {
    expect(parseCoordinates('95, 10')).toBeNull();
    expect(parseCoordinates('10, 181')).toBeNull();
    expect(parseCoordinates('Rotterdam')).toBeNull();
    expect(parseCoordinates('Pier 39')).toBeNull();
    expect(parseCoordinates('12')).toBeNull();
    expect(parseCoordinates('1, 2, 3')).toBeNull();
  });
});
