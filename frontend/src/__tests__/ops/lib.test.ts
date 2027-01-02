import { describe, expect, it } from 'vitest';
import { age, duration, isoToUtcInput, metres, NA, nm, num, parseNum, tonnes, untilDeparture, usd, utc, utcInputToIso, windKn, withRange } from '../../ops/lib/format';
import { METRICS, NO_DATA, RISK, riskClassOf, scorePoints, securityBin } from '../../ops/lib/classify';
import { continuousSegments, labelPoints } from '../../ops/lib/route';
import { validImo } from '../../ops/lib/imo';
import { ops, parseOps } from '../../ops/lib/opsRouter';
import { parseRoute } from '../../lib/router';
import { happyPlan } from './fixture';

describe('formatting', () => {
  it('says that a value is missing and keeps a real zero', () => {
    for (const f of [num, nm, tonnes, metres, usd, windKn, duration, utc]) {
      expect(f(null as never)).toBe(NA);
      expect(f(undefined as never)).toBe(NA);
    }
    expect(num(Number.NaN)).toBe(NA);
    expect(withRange(null, 1, 2)).toBe(NA);
    expect(nm(0)).toBe('0 nm');
    expect(usd(0)).toBe('$0');
  });

  it('formats units, ranges and times', () => {
    expect(windKn(10)).toBe('19 kn');
    expect(withRange(1420, 1278, 1605, 0, 't')).toBe('1,420 t (1,278–1,605)');
    expect(withRange(1420, null, null, 0, 't')).toBe('1,420 t');
    expect(duration(51)).toBe('2 d 3 h');
    expect(duration(23.7)).toBe('1 d 0 h');
    const now = Date.parse('2027-01-02T12:00:00Z');
    expect(age('2027-01-02T11:20:00Z', now)).toBe('40 min ago');
    expect(untilDeparture('2027-01-02T09:00:00Z', now)).toBe('departure time passed 3 h ago');
  });

  it('treats form times as UTC and parses numbers', () => {
    expect(utcInputToIso('2027-01-10T06:00')).toBe('2027-01-10T06:00:00.000Z');
    expect(isoToUtcInput('2027-01-10T06:00:00+02:00')).toBe('2027-01-10T04:00');
    expect(utcInputToIso('')).toBeNull();
    expect(parseNum(' ')).toBeNull();
    expect(parseNum('14,5')).toBe(14.5);
    expect(parseNum('x')).toBeNaN();
  });
});

describe('classification', () => {
  it('uses the limits of the risk service', () => {
    expect([0, 24.9, 25, 49.9, 50, 74.9, 75, 100].map(riskClassOf)).toEqual(['LOW', 'LOW', 'MODERATE', 'MODERATE', 'HIGH', 'HIGH', 'SEVERE', 'SEVERE']);
    expect(riskClassOf(null)).toBeNull();
  });

  it('never gives missing data a class', () => {
    const s = { ...happyPlan().candidates[0].segments[0], riskScore: null, riskClassification: null, securityLevel: null, conditions: null };
    for (const m of Object.values(METRICS)) expect(m.bin(s)).toBe(NO_DATA);
    expect(METRICS.wave.text(s)).toBe(NA);
    expect(securityBin(0)).not.toBe(NO_DATA);
  });

  it('trusts the class sent by the server and draws worse classes thicker', () => {
    const s = { ...happyPlan().candidates[0].segments[0], riskScore: 49, riskClassification: 'HIGH' as const };
    expect(METRICS.risk.bin(s)).toBe(RISK.HIGH);
    for (const m of Object.values(METRICS)) expect(m.bins.every((b, i) => i === 0 || b.width > m.bins[i - 1].width)).toBe(true);
  });

  it('reads score contributions as points or as fractions', () => {
    const c = happyPlan().candidates[0];
    const sum = (x: typeof c) => scorePoints(x).reduce((t, p) => t + p.points, 0);
    expect(sum(c)).toBeCloseTo(c.score!.total);
    const fractions = { ...c, score: { ...c.score!, components: c.score!.components.map((x) => ({ ...x, contribution: x.contribution! / 100 })) } };
    expect(sum(fractions)).toBeCloseTo(c.score!.total);
  });
});

it('keeps a route across the antimeridian in one piece', () => {
  const base = happyPlan().candidates[0].segments[0];
  const seg = (a: [number, number], b: [number, number]) => ({ ...base, start: a, end: b, coordinates: [a, b] });
  const lines = continuousSegments([seg([178, 10], [-179, 12]), seg([-179, 12], [-170, 20])], 178);
  expect(lines).toEqual([[[178, 10], [181, 12]], [[181, 12], [190, 20]]]);
});

it('names each route where it is away from the others', () => {
  const [a, b] = labelPoints([[[0, 0], [10, 5], [20, 0]], [[0, 0], [10, -30], [20, 0]]]);
  expect(a).toEqual([10, 5]);
  expect(b).toEqual([10, -30]);
  expect(labelPoints([[], [[1, 2]]])).toEqual([null, [1, 2]]);
});

it('checks the IMO check digit', () => {
  expect(validImo('9074729')).toBe(true);
  expect(validImo('IMO 9074729')).toBe(true);
  expect(validImo('9074728')).toBe(false);
  expect(validImo('907472')).toBe(false);
});

it('routes the operations workspace without touching the other pages', () => {
  expect(['#/', '', '#/plan', '#/ops', '#/ops/voyages/1', '#/opsx'].map(parseRoute)).toEqual(['landing', 'landing', 'plan', 'ops', 'ops', 'landing']);
  const { parts, query } = parseOps(`${ops('voyages', 'a b/c')}?page=2`);
  expect(parts).toEqual(['voyages', 'a b/c']);
  expect(query.get('page')).toBe('2');
});
