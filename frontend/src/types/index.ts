// Mirrors app/api/v1/schemas.py (VoyageIQ API v1, Phase 1).
// Fields typed as Record<string, unknown> on the backend (Dict[str, Any]) are given the concrete
// shapes the routing engine currently emits (app/routing/engine.py); they are optional where the
// engine does not always set them.

export interface LonLat {
  lon: number;
  lat: number;
}

/** [lon, lat] pair, WGS84 degrees. */
export type Position = [number, number];

// ------------------------------------------------------------------ errors
export interface ErrorBody {
  code: string;
  message: string;
  details: Record<string, unknown>;
  request_id?: string;
  /** Spelling used by the platform backend. */
  requestId?: string;
}

export interface ErrorResponse {
  error: ErrorBody;
}

// ------------------------------------------------------------------- zones
export type ZoneKind = 'polygon' | 'circle';
export type ZoneSourceType = 'user' | 'official' | 'system_candidate';

export interface ZoneDefinition {
  kind: ZoneKind;
  coordinates?: Position[] | null;
  center?: Position | null;
  radius_km?: number | null;
  buffer_km?: number;
}

export interface ZoneCreate extends ZoneDefinition {
  name: string;
  reason?: string;
  source_type?: ZoneSourceType;
  valid_from?: string | null;
  valid_to?: string | null;
  active?: boolean;
}

export interface ZoneUpdate {
  name?: string;
  reason?: string;
  active?: boolean;
  valid_from?: string | null;
  valid_to?: string | null;
  geometry?: ZoneDefinition;
}

/** GeoJSON geometry (Polygon or MultiPolygon for zones). */
export interface GeoJsonGeometry {
  type: string;
  coordinates: unknown;
}

export interface ZoneOut {
  id: string;
  name: string;
  kind: ZoneKind | string;
  source_type: ZoneSourceType | string;
  reason: string;
  spec: Record<string, unknown>;
  /** Effective (buffered) GeoJSON geometry used for routing. */
  geometry: GeoJsonGeometry;
  buffer_km: number;
  valid_from: string | null;
  valid_to: string | null;
  active: boolean;
  effective_now: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface InlineZone extends ZoneDefinition {
  name?: string;
  valid_from?: string | null;
  valid_to?: string | null;
}

export interface ConstraintSelection {
  use_saved_zones?: boolean;
  zone_ids?: string[] | null;
  inline_zones?: InlineZone[];
  evaluate_at?: string | null;
}

// ------------------------------------------------------------------ routes
export interface CandidatesRequest {
  origin: LonLat;
  destination: LonLat;
  waypoints?: LonLat[];
  constraints?: ConstraintSelection;
  refinement_level?: number;
  max_alternatives?: number;
  persist?: boolean;
}

export interface ValidateRequest {
  coordinates: Position[];
  constraints?: ConstraintSelection;
}

export interface RerouteRequest {
  current_position: LonLat;
  destination: LonLat;
  waypoints?: LonLat[];
  previous_route?: Position[] | null;
  previous_route_set_id?: string | null;
  previous_candidate_id?: string | null;
  constraints?: ConstraintSelection;
  speed_kn?: number | null;
  refinement_level?: number;
  max_alternatives?: number;
  persist?: boolean;
}

export interface Passage {
  id: string;
  name: string;
}

export interface InvalidSegment {
  segment_index?: number;
  from_coord?: Position;
  to_coord?: Position;
  distance_km?: number;
  reason_code?: string;
  reason?: string;
  zone_ids?: string[];
  [key: string]: unknown;
}

export interface ValidationReport {
  is_valid: boolean;
  total_distance_km?: number;
  segment_count?: number;
  invalid_segments: InvalidSegment[];
  checks?: Record<string, unknown>;
  validator_version?: string;
  method?: string;
  error?: string | null;
  [key: string]: unknown;
}

export interface Leg {
  leg: number;
  from: Position;
  to: Position;
  distance_km: number;
  geometry_source: 'refined' | 'refined_repaired' | 'direct' | 'coarse_fallback' | string;
  points: number;
}

export interface Candidate {
  id: string;
  rank: number;
  label: string;
  strategy: string;
  method: string;
  coordinates: Position[];
  distance_km: number;
  distance_nm: number;
  traversed_passages: Passage[];
  legs: Leg[];
  validation: ValidationReport;
  warnings: string[];
  explanation: string[];
  // extra="allow" fields the engine currently emits
  coarse_distance_km?: number;
  refinement_level?: number;
  regional_nodes_count?: number;
  regional_edges_count?: number;
}

export interface RejectedCandidate {
  strategy?: string;
  label?: string;
  reason_code?: string;
  reason?: string;
  details?: Record<string, unknown>;
}

export interface SnapInfo {
  role: string;
  input: Position;
  snapped: Position;
  distance_km: number;
  method?: string;
}

export interface ZoneSummary {
  id: string;
  name: string;
  kind: string;
  source_type: string;
  buffer_km: number;
  valid_from: string | null;
  valid_to: string | null;
  ignored_reason?: string;
  [key: string]: unknown;
}

export interface ConstraintSummary {
  evaluated_at?: string;
  applied_zones?: ZoneSummary[];
  ignored_zones?: ZoneSummary[];
  [key: string]: unknown;
}

export interface RerouteCandidateDelta {
  candidate_id: string;
  label: string;
  added_distance_km: number;
  added_distance_nm: number;
  expected_delay_hours?: number;
  delay_assumption?: string;
}

export interface RerouteComparison {
  previous_route_provided: boolean;
  previous_distance_km?: number;
  previous_route_still_valid?: boolean;
  previous_route_violations?: InvalidSegment[];
  affected_zone_ids?: string[];
  candidates?: RerouteCandidateDelta[];
  reason?: string;
}

export type CandidateSetStatus = 'ok' | 'no_feasible_route';

export interface CandidateSetResponse {
  route_set_id: string | null;
  status: CandidateSetStatus;
  reason_code: string | null;
  message: string | null;
  candidates: Candidate[];
  rejected: RejectedCandidate[];
  snapping: SnapInfo[];
  warnings: string[];
  constraints: ConstraintSummary | null;
  versions: Record<string, unknown>;
  data_limitations: string[];
  requested_alternatives: number;
  returned_alternatives: number;
  fewer_alternatives_reason: string | null;
  timings_ms: Record<string, number>;
  comparison: RerouteComparison | null;
  failure_details?: Record<string, unknown>;
}

export interface ValidationResponse extends ValidationReport {
  total_distance_km: number;
  segment_count: number;
  checks: Record<string, unknown>;
  validator_version: string;
  constraints?: ConstraintSummary | null;
}

// ------------------------------------------------------------------- ports
export type PortCategory = 'container' | 'cargo' | 'energy-terminal' | 'naval' | 'fishing' | 'ferry' | 'river-port' | 'seaport';

export interface Port {
  id: string;
  name: string;
  country: string;
  lon: number;
  lat: number;
  region: string;
  notes?: string | null;
  country_code?: string;
  sea?: string;
  category?: PortCategory;
  harbor_size?: string;
  harbor_type?: string;
  unlocode?: string;
  wpi_number?: number;
  alternate_name?: string;
  also_known_as?: string[];
  /** Wikidata item matched to this port. */
  wikidata?: string;
  website?: string;
  /** Wikimedia Commons file name linked to the port's Wikidata item. */
  image?: string;
  /** The image was checked by hand to show this port. */
  image_reviewed?: boolean;
  commons_category?: string;
  position_source?: string;
  aliases?: string[];
}

export interface PortListResponse {
  catalogue_version: string;
  provenance: string;
  total?: number;
  ports: Port[];
}

// ------------------------------------------------------------------ health
export interface ReadinessResponse {
  status: 'ready' | 'not_ready';
  checks: {
    water_index?: boolean;
    ocean_graph?: boolean;
    database?: boolean;
    graph_nodes?: number;
    graph_edges?: number;
    [key: string]: unknown;
  };
  versions: Record<string, unknown>;
}

// --------------------------------------------------------------- UI state
/** A route endpoint chosen from the port catalogue or by clicking the map. */
export interface Endpoint extends LonLat {
  label: string;
  portId?: string;
}

/** What a click on the main map currently does. */
export type MapMode =
  | { kind: 'none' }
  | { kind: 'pick'; target: 'origin' | 'destination' | number } // number = stop index
  | { kind: 'zone-polygon' }
  | { kind: 'zone-circle' }
  | { kind: 'position' };

export type HealthState =
  | { kind: 'loading' }
  | { kind: 'ready'; body: ReadinessResponse }
  | { kind: 'not_ready'; body: ReadinessResponse }
  | { kind: 'unreachable'; code: string; message: string };

/** In-progress exclusion zone being drawn on the map (not yet persisted). */
export type ZoneDraft =
  | { kind: 'polygon'; vertices: Position[]; closed: boolean }
  | { kind: 'circle'; center: Position | null; radiusKm: number };

// -------------------------------------------------------------------- meta
export interface MetaPassage {
  id: string;
  name: string;
  supported: boolean;
  bbox: [number, number, number, number] | null; // [minLon, minLat, maxLon, maxLat]
  note: string | null;
}

export interface MetaResponse {
  limits: {
    max_waypoints: number;
    max_validate_points: number;
    max_alternatives: number;
    refinement_levels: number[];
    route_rate_limit_per_minute: number;
    max_inline_zones?: number;
    route_compute_budget_s?: number;
  };
  /** open: anyone may change shared zones/vessels; token/disabled: visitors keep their own in the browser. */
  write_access?: 'open' | 'token' | 'disabled';
  passages: MetaPassage[];
}

// ----------------------------------------------------------------- vessels
export const VESSEL_TYPES = ['container', 'bulk_carrier', 'tanker', 'lng_carrier', 'general_cargo', 'ro_ro', 'passenger', 'other'] as const;
export const FUEL_TYPES = ['VLSFO', 'HFO', 'LFO', 'MDO', 'MGO', 'LNG'] as const;

export interface VesselIn {
  name: string;
  vessel_type: (typeof VESSEL_TYPES)[number];
  imo_number?: string | null;
  dwt_t?: number | null;
  length_m?: number | null;
  beam_m?: number | null;
  design_draft_m?: number | null;
  service_speed_kn: number;
  ref_speed_kn?: number | null;
  ref_consumption_tpd?: number | null;
  fuel_type?: string;
  data_source?: string;
}

export interface Vessel extends VesselIn {
  id: string;
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------- evaluate
export interface EvaluateRequest {
  route_set_id?: string | null;
  candidate_ids?: string[] | null;
  coordinates?: Position[] | null;
  /** Saved vessel id, or `vessel` for an unsaved profile (exactly one of the two). */
  vessel_id?: string | null;
  vessel?: VesselIn | null;
  speed_kn?: number | null;
  departure_time: string;
  include_conditions?: boolean;
}

export interface Estimate {
  quantity: string;
  value: number | null;
  units: string;
  method: string;
  method_version?: string;
  low?: number | null;
  high?: number | null;
  assumptions: string[];
  coverage?: number | null;
  abstained: boolean;
  reason: string;
}

export interface CandidateEvaluation {
  candidate_id: string;
  label: string;
  distance_km: number;
  duration: Estimate;
  eta: Estimate;
  fuel: Estimate;
  co2: Estimate;
  conditions_summary: unknown;
  conditions_provider: unknown;
}

export interface EvaluateResponse {
  vessel: Vessel;
  speed_kn: number;
  departure_time: string;
  evaluations: CandidateEvaluation[];
  notice: string;
}
