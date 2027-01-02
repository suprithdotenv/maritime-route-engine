// Platform API shapes (docs/API_CONTRACTS.md, section 1). Missing data is null plus a status, never zero.
import type { Position } from '../../types';

export type DataStatus = 'LIVE' | 'CACHED' | 'HISTORICAL' | 'SYNTHETIC' | 'UNAVAILABLE';
export type RiskClass = 'LOW' | 'MODERATE' | 'HIGH' | 'SEVERE';
export type VoyageStatus = 'DRAFT' | 'PLANNED' | 'ROUTE_SELECTED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
export type VesselType = 'container' | 'bulk_carrier' | 'tanker' | 'lng_carrier' | 'general_cargo' | 'ro_ro' | 'passenger' | 'other';
export type FuelType = 'HFO' | 'LFO' | 'VLSFO' | 'MDO' | 'MGO' | 'LNG';
export type PriorityKey = 'safety' | 'fuel' | 'time' | 'cost';
export type Priorities = Record<PriorityKey, number>;

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: 'OPERATOR' | 'ADMIN';
  priorities: Priorities;
  createdAt: string;
}

export interface AuthResponse {
  accessToken: string;
  expiresInSeconds: number;
  user: User;
}

export interface VesselInput {
  name: string;
  vesselType: VesselType;
  imoNumber?: string | null;
  dwtT?: number | null;
  lengthM?: number | null;
  beamM?: number | null;
  designDraftM?: number | null;
  serviceSpeedKn: number;
  refSpeedKn?: number | null;
  refConsumptionTpd?: number | null;
  fuelType: FuelType;
  maxWaveHeightM?: number | null;
  dailyOperatingCostUsd?: number | null;
}

export interface Vessel extends VesselInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export interface Place {
  name: string;
  lon: number;
  lat: number;
}

export interface VoyageSummary {
  id: string;
  name: string;
  vesselId: string;
  vesselName: string;
  origin: Place;
  destination: Place;
  departureTime: string;
  status: VoyageStatus;
  selectedCandidateLabel: string | null;
  distanceNm: number | null;
  riskScore: number | null;
  fuelT: number | null;
  openAlerts: number;
  updatedAt: string;
}

export interface Selection {
  planId: string;
  candidateId: string;
  selectedAt: string;
  overrideReason: string | null;
}

export interface Voyage extends VoyageSummary {
  speedKn: number | null;
  loadFactor: number | null;
  fuelPriceUsdPerT: number | null;
  priorities: Priorities | null;
  latestPlan: Plan | null;
  selection: Selection | null;
}

export interface VoyageInput {
  name: string;
  vesselId: string;
  origin: Place;
  destination: Place;
  departureTime: string;
  speedKn?: number | null;
  loadFactor?: number | null;
  fuelPriceUsdPerT?: number | null;
  priorities?: Priorities;
}

export interface Page<T> {
  items: T[];
  page: number;
  size: number;
  total: number;
}

export interface DataSource {
  kind: 'ROUTING' | 'WEATHER_OCEAN' | 'SECURITY' | 'RISK_MODEL' | 'FUEL_MODEL';
  provider: string;
  status: DataStatus;
  retrievedAt: string | null;
  validUntil: string | null;
  coverage: number | null;
  attribution: string | null;
  note: string | null;
}

export interface ModelInfo {
  name: string;
  version: string;
  trainingData: 'SYNTHETIC' | 'OBSERVED';
  trainedAt: string | null;
  validated: boolean;
  notice: string | null;
}

export interface SegmentConditions {
  waveHeightM: number | null;
  waveDirectionDeg: number | null;
  wavePeriodS: number | null;
  windSpeedMs: number | null;
  windDirectionDeg: number | null;
  windGustMs: number | null;
  currentSpeedMs: number | null;
  currentDirectionDeg: number | null;
  visibilityM: number | null;
  status: DataStatus;
}

export interface RiskFactor {
  feature: string;
  label: string;
  contribution: number;
}

export interface Segment {
  index: number;
  start: Position;
  end: Position;
  coordinates: Position[];
  distanceNm: number;
  headingDeg: number | null;
  eta: string | null;
  conditions: SegmentConditions | null;
  securityLevel: number | null;
  riskScore: number | null;
  riskClassification: RiskClass | null;
  riskFactors: RiskFactor[] | null;
  fuelT: number | null;
}

export interface ScoreComponent {
  key: PriorityKey;
  weight: number;
  value: number | null;
  contribution: number | null;
  detail: string | null;
}

export interface PlanCandidate {
  id: string;
  label: string;
  rank: number;
  recommended: boolean;
  feasible: boolean;
  violations: string[];
  coordinates: Position[];
  distanceNm: number;
  durationHours: number | null;
  eta: string | null;
  passages: { id: string; name: string }[];
  fuel: { valueT: number; lowT: number | null; highT: number | null; co2T: number | null; method: string } | null;
  cost: { fuelUsd: number | null; operatingUsd: number | null; totalUsd: number | null } | null;
  risk: { score: number; low: number | null; high: number | null; classification: RiskClass } | null;
  weather: {
    coverage: number;
    waveCoverage?: number;      // absent in plans made before it was added
    maxWaveHeightM: number | null;
    maxWindSpeedMs: number | null;
    maxGustMs: number | null;
    minVisibilityM: number | null;
    maxCurrentMs: number | null;
  } | null;
  security: { maxLevel: number; areas: { id: string; name: string; level: number; distanceNm: number | null }[] } | null;
  score: { total: number; components: ScoreComponent[] } | null;
  explanation: string[];
  segments: Segment[];
  warnings: string[];
}

export interface Plan {
  id: string;
  voyageId: string;
  createdAt: string;
  priorities: Priorities;
  candidates: PlanCandidate[];
  recommendation: {
    candidateId: string | null;
    headline: string;
    reasons: string[];
    tradeoffs: string[];
    cautions: string[];
    confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  };
  sources: DataSource[];
  degraded: boolean;
  warnings: string[];
  limitations: string[];
  engineVersions: Record<string, unknown>;
  models: { risk: ModelInfo | null; fuel: ModelInfo | null } | null;
}

export interface MonitoringSnapshot {
  id: string;
  at: string;
  position: { lon: number; lat: number; source: 'REPORTED' | 'ESTIMATED' } | null;
  remainingNm: number | null;
  riskScore: number | null;
  maxWaveHeightM: number | null;
  maxWindSpeedMs: number | null;
  fuelRemainingT: number | null;
  eta: string | null;
  sources: DataSource[];
  changes: string[];
}

export interface PositionReport {
  lon: number;
  lat: number;
  reportedAt: string;
  speedKn: number | null;
}

export interface Alert {
  id: string;
  voyageId: string;
  voyageName: string;
  type: 'WEATHER' | 'RISK' | 'SECURITY' | 'ETA' | 'OFF_ROUTE' | 'DATA';
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  message: string;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt?: string | null;
}

export interface Monitoring {
  snapshots: MonitoringSnapshot[];
  positions: PositionReport[];
  alerts: Alert[];
}

export interface Dashboard {
  activeVoyages: VoyageSummary[];
  recentVoyages: VoyageSummary[];
  openAlerts: Alert[];
  counts: { vessels: number; voyages: number; active: number; alerts: number };
}

export interface SecurityArea {
  id: string;
  name: string;
  level: number;
  category: string | null;
  summary: string | null;
  guidance: string | null;
  geometry: GeoJSON.Geometry;
  source: string | null;
  sourceUrl: string | null;
  publishedAt: string | null;
  reviewedAt: string | null;
  status: DataStatus;
  approximate: boolean;
}

export interface ServiceState {
  name: 'route-engine' | 'ml-service' | 'database' | 'weather' | 'security-feed';
  state: 'UP' | 'DEGRADED' | 'DOWN' | 'DISABLED';
  detail: string | null;
  checkedAt: string | null;
}
