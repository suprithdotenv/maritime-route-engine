// Contract-shaped plans for the tests (docs/API_CONTRACTS.md, section 1).
import type { Plan, PlanCandidate, Segment } from '../../ops/api/types.ts';

type P = [number, number];
const T0 = Date.parse('2027-01-10T06:00:00Z');

function segments(coords: P[], nm: number, wave: number, risk: (i: number, n: number) => number | null, per = 4): Segment[] {
  const n = (coords.length - 1) * per;
  return Array.from({ length: n }, (_, k) => {
    const i = Math.floor(k / per);
    const at = (f: number): P => [coords[i][0] + (coords[i + 1][0] - coords[i][0]) * f, coords[i][1] + (coords[i + 1][1] - coords[i][1]) * f];
    const [start, end] = [at((k % per) / per), at((k % per + 1) / per)];
    const score = risk(k, n);
    const swell = wave * (0.35 + 0.65 * Math.abs(Math.sin(k * 0.45)));
    return {
      index: k, start, end, coordinates: [start, end], distanceNm: nm / n, headingDeg: 290, eta: new Date(T0 + (k / n) * 22 * 86_400_000).toISOString(),
      conditions: {
        waveHeightM: swell, waveDirectionDeg: 220, wavePeriodS: 8, windSpeedMs: 4 + swell * 3, windDirectionDeg: 235, windGustMs: 6 + swell * 4,
        currentSpeedMs: 0.4, currentDirectionDeg: 90, visibilityM: 12_000, status: 'CACHED',
      },
      securityLevel: k > n * 0.35 && k < n * 0.5 ? 3 : 0, riskScore: score,
      riskClassification: score === null ? null : score < 25 ? 'LOW' : score < 50 ? 'MODERATE' : score < 75 ? 'HIGH' : 'SEVERE',
      riskFactors: score === null ? [] : [{ feature: 'wave_height_m', label: 'Wave height', contribution: score * 0.4 }, { feature: 'security_level', label: 'Security area', contribution: score * 0.2 }, { feature: 'visibility_m', label: 'Visibility', contribution: -1.2 }],
      fuelT: 1400 / n,
    };
  });
}

const SUEZ: P[] = [[103.8, 1.2], [97, 5.8], [80.4, 5.6], [60, 12], [51.5, 12.4], [43.4, 12.6], [38, 20], [32.6, 29.7], [32.3, 31.6], [14, 36], [-5.6, 35.9], [-9.8, 38.5], [-5.8, 48.8], [1.5, 51], [4, 52]];
const CAPE: P[] = [[103.8, 1.2], [104.9, -6], [80, -20], [45, -32], [19, -35.5], [5, -20], [-17.5, 5], [-18.5, 20], [-10, 38], [-5.8, 48.8], [1.5, 51], [4, 52]];
const SUNDA: P[] = [[103.8, 1.2], [104.9, -6], [85, -2], [60, 11], [51.5, 12.9], [43.4, 12.6], [38, 20], [32.6, 29.7], [32.3, 31.6], [14, 37.2], [-5.6, 35.9], [-10.2, 42], [-5.8, 48.8], [1.5, 51], [4, 52]];

function candidate(id: string, label: string, rank: number, coords: P[], nm: number, fuel: number, wave: number, risk: (i: number, n: number) => number, over: Partial<PlanCandidate> = {}): PlanCandidate {
  const list = segments(coords, nm, wave, risk);
  const top = Math.max(...list.map((s) => s.riskScore ?? 0));
  const parts = [0.5 * (100 - top), 0.2 * (100 - fuel / 40), 0.15 * (110 - nm / 200), 0.15 * (100 - fuel / 50)].map((v) => Math.max(0, v));
  return {
    id, label, rank, recommended: rank === 1, feasible: true, violations: [], coordinates: coords, distanceNm: nm, durationHours: nm / 16,
    eta: new Date(T0 + (nm / 16) * 3_600_000).toISOString(), passages: [{ id: 'malacca', name: 'Malacca Strait' }],
    fuel: { valueT: fuel, lowT: fuel * 0.9, highT: fuel * 1.13, co2T: fuel * 3.151, method: 'residual_model' },
    cost: { fuelUsd: fuel * 610, operatingUsd: nm * 90, totalUsd: fuel * 610 + nm * 90 },
    risk: { score: top, low: top - 7, high: top + 9, classification: top < 25 ? 'LOW' : top < 50 ? 'MODERATE' : top < 75 ? 'HIGH' : 'SEVERE' },
    weather: { coverage: 0.82, maxWaveHeightM: wave, maxWindSpeedMs: 4 + wave * 3, maxGustMs: 6 + wave * 4, minVisibilityM: 12_000, maxCurrentMs: 0.9 },
    security: { maxLevel: 3, areas: [{ id: 'gulf-of-aden', name: 'Gulf of Aden', level: 3, distanceNm: 612 }] },
    score: {
      total: parts.reduce((a, b) => a + b, 0),
      components: (['safety', 'fuel', 'time', 'cost'] as const).map((key, i) => ({ key, weight: [0.5, 0.2, 0.15, 0.15][i], value: parts[i] / [0.5, 0.2, 0.15, 0.15][i], contribution: parts[i], detail: ['Predicted risk of the worst stretches', 'Compared with the lowest consumption', 'Compared with the earliest arrival', 'Fuel and operating cost'][i] })),
    },
    explanation: ['Passes the Gulf of Aden in daylight at the planned speed.'], segments: list, warnings: [], ...over,
  };
}

export function happyPlan(): Plan {
  return {
    id: 'plan-1', voyageId: 'voyage-1', createdAt: '2027-01-02T08:00:00Z', priorities: { safety: 50, fuel: 20, time: 15, cost: 15 },
    candidates: [
      candidate('c1', 'Via Suez', 1, SUEZ, 8290, 1420, 3.1, (i, n) => 14 + 42 * Math.exp(-(((i / n - 0.38) * 9) ** 2))),
      candidate('c2', 'Via Cape of Good Hope', 2, CAPE, 11_760, 2010, 6.4, (i, n) => 16 + 62 * Math.exp(-(((i / n - 0.36) * 7) ** 2)), { security: { maxLevel: 0, areas: [] } }),
      candidate('c3', 'Via Sunda and Suez', 3, SUNDA, 8740, 1500, 3.4, (i, n) => 18 + 30 * Math.exp(-(((i / n - 0.4) * 8) ** 2)), { feasible: false, violations: ['Sunda Strait: draft 15.5 m is over the 12.0 m limit'] }),
    ],
    recommendation: {
      candidateId: 'c1', headline: 'Via Suez arrives 9 days earlier and burns 590 t less than the Cape route',
      reasons: ['Lowest fuel use of the feasible routes', 'Highest waves are 3.1 m, against 6.4 m south of Africa'],
      tradeoffs: ['Crosses the Gulf of Aden, security level 3'], cautions: ['Forecast covers the first 16 days only'], confidence: 'MEDIUM',
    },
    sources: [
      { kind: 'ROUTING', provider: 'VoyageIQ route engine', status: 'LIVE', retrievedAt: '2027-01-02T08:00:00Z', validUntil: null, coverage: 1, attribution: null, note: null },
      { kind: 'WEATHER_OCEAN', provider: 'Open-Meteo', status: 'CACHED', retrievedAt: '2027-01-02T07:20:00Z', validUntil: '2027-01-02T10:20:00Z', coverage: 0.82, attribution: 'Weather data by Open-Meteo.com', note: null },
      { kind: 'SECURITY', provider: 'Stored reference areas', status: 'HISTORICAL', retrievedAt: '2026-11-20T00:00:00Z', validUntil: null, coverage: null, attribution: null, note: 'Simplified boundaries' },
      { kind: 'RISK_MODEL', provider: 'ML service', status: 'SYNTHETIC', retrievedAt: '2027-01-02T08:00:00Z', validUntil: null, coverage: null, attribution: null, note: null },
      { kind: 'FUEL_MODEL', provider: 'ML service', status: 'SYNTHETIC', retrievedAt: '2027-01-02T08:00:00Z', validUntil: null, coverage: null, attribution: null, note: null },
    ],
    degraded: false, warnings: [], limitations: ['Predictions are not validated against real voyages.'], engineVersions: { graph: 'g1' },
    models: {
      risk: { name: 'risk-gbm', version: '1.0.0', trainingData: 'SYNTHETIC', trainedAt: '2026-12-20T00:00:00Z', validated: false, notice: 'For development and demonstration.' },
      fuel: { name: 'fuel-residual', version: '1.0.0', trainingData: 'SYNTHETIC', trainedAt: '2026-12-20T00:00:00Z', validated: false, notice: 'For development and demonstration.' },
    },
  };
}

/** No weather and no prediction service: nulls everywhere the contract allows them. */
export function degradedPlan(): Plan {
  const p = happyPlan();
  return {
    ...p, id: 'plan-2', degraded: true, models: null, warnings: ['Ranking uses distance and time only.'],
    recommendation: { ...p.recommendation, headline: 'Via Suez is the shorter feasible route', confidence: 'LOW' },
    sources: p.sources.map((s) => (s.kind === 'WEATHER_OCEAN' ? { ...s, status: 'UNAVAILABLE', note: 'The forecast provider timed out', retrievedAt: null, validUntil: null, coverage: 0 }
      : s.kind === 'RISK_MODEL' ? { ...s, status: 'UNAVAILABLE', note: 'The prediction service is offline', retrievedAt: null } : s)),
    candidates: p.candidates.map((c, i) => ({
      ...c, risk: null, cost: null, fuel: i === 0 ? { valueT: 1380, lowT: null, highT: null, co2T: 4348, method: 'cube_law_baseline' } : null,
      weather: { coverage: 0, maxWaveHeightM: null, maxWindSpeedMs: null, maxGustMs: null, minVisibilityM: null, maxCurrentMs: null },
      score: { total: c.score!.total, components: c.score!.components.filter((x) => x.key === 'time').map((x) => ({ ...x, weight: 1, contribution: c.score!.total })) },
      segments: c.segments.map((s) => ({
        ...s, riskScore: null, riskClassification: null, riskFactors: [], fuelT: null,
        conditions: { waveHeightM: null, waveDirectionDeg: null, wavePeriodS: null, windSpeedMs: null, windDirectionDeg: null, windGustMs: null, currentSpeedMs: null, currentDirectionDeg: null, visibilityM: null, status: 'UNAVAILABLE' },
      })),
    })),
  };
}

export function noRecommendationPlan(): Plan {
  const p = happyPlan();
  return {
    ...p, id: 'plan-3',
    candidates: p.candidates.map((c) => ({ ...c, recommended: false, feasible: false, violations: ['Waves of 6.4 m are over the vessel limit of 3.0 m'] })),
    recommendation: { candidateId: null, headline: 'Every route breaks a vessel limit', reasons: ['All routes meet waves over 3.0 m'], tradeoffs: [], cautions: ['Consider a later departure'], confidence: 'LOW' },
  };
}
