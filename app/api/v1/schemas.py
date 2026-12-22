"""/api/v1 request and response schemas (Pydantic v2)."""
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from typing_extensions import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.config import settings


FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]


def _check_pair(v):
    if not (-180.0 <= v[0] <= 180.0 and -90.0 <= v[1] <= 90.0):
        raise ValueError("Coordinate must be [lon, lat] with lon in [-180, 180] and lat in [-90, 90].")
    return v


LonLatPair = Annotated[List[FiniteFloat], Field(min_length=2, max_length=2), AfterValidator(_check_pair)]


class LonLat(BaseModel):
    lon: float = Field(..., ge=-180.0, le=180.0, description="Longitude, WGS84 degrees")
    lat: float = Field(..., ge=-90.0, le=90.0, description="Latitude, WGS84 degrees")

    def t(self):
        return (self.lon, self.lat)


# --------------------------------------------------------------------- errors
class ErrorBody(BaseModel):
    code: str
    message: str
    details: Dict[str, Any] = Field(default_factory=dict)


class ErrorResponse(BaseModel):
    error: ErrorBody


# ---------------------------------------------------------------------- zones
class ZoneDefinition(BaseModel):
    """Exclusion zone definition. Polygon: `coordinates` = [[lon, lat], ...] (>= 3 vertices).
    Circle: `center` = [lon, lat] and `radius_km` (geodesic)."""
    kind: Literal["polygon", "circle"]
    coordinates: Optional[List[List[float]]] = Field(default=None, max_length=1000)
    center: Optional[List[float]] = Field(default=None, min_length=2, max_length=2)
    radius_km: Optional[float] = Field(default=None, gt=0, le=2000)
    buffer_km: float = Field(default=0.0, ge=0, le=500)

    @field_validator("coordinates")
    @classmethod
    def _pairs(cls, v):
        if v is not None:
            for c in v:
                if len(c) != 2:
                    raise ValueError("Each vertex must be [lon, lat].")
        return v


class ZoneCreate(ZoneDefinition):
    name: str = Field(..., min_length=1, max_length=200)
    reason: str = Field(default="", max_length=2000)
    source_type: Literal["user", "official", "system_candidate"] = "user"
    valid_from: Optional[datetime] = None
    valid_to: Optional[datetime] = None
    active: bool = True

    @model_validator(mode="after")
    def _window(self):
        if self.valid_from and self.valid_to and self.valid_to <= self.valid_from:
            raise ValueError("valid_to must be after valid_from.")
        return self


class ZoneUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    reason: Optional[str] = Field(default=None, max_length=2000)
    active: Optional[bool] = None
    valid_from: Optional[datetime] = None
    valid_to: Optional[datetime] = None
    geometry: Optional[ZoneDefinition] = None


class ZoneOut(BaseModel):
    id: str
    name: str
    kind: str
    source_type: str
    reason: str
    spec: Dict[str, Any]
    geometry: Dict[str, Any] = Field(description="Effective (buffered) GeoJSON geometry used for routing")
    buffer_km: float
    valid_from: Optional[datetime]
    valid_to: Optional[datetime]
    active: bool
    effective_now: bool
    created_by: str
    created_at: datetime
    updated_at: datetime


class ZoneEventOut(BaseModel):
    id: str
    zone_id: str
    event_type: str
    actor: str
    request_id: Optional[str]
    at: datetime
    before: Optional[Dict[str, Any]]
    after: Optional[Dict[str, Any]]


class InlineZone(ZoneDefinition):
    """An unsaved zone sent with a single request (what-if)."""
    name: str = Field(default="ad-hoc zone", max_length=200)
    valid_from: Optional[datetime] = None
    valid_to: Optional[datetime] = None


class ConstraintSelection(BaseModel):
    use_saved_zones: bool = Field(default=True, description="Apply persisted zones effective at `evaluate_at`")
    zone_ids: Optional[List[str]] = Field(default=None, max_length=200,
                                          description="Restrict saved zones to these ids (default: all)")
    inline_zones: List[InlineZone] = Field(default_factory=list, max_length=50)
    evaluate_at: Optional[datetime] = Field(default=None, description="Zone validity reference time (default: now)")


# --------------------------------------------------------------------- routes
class CandidatesRequest(BaseModel):
    origin: LonLat
    destination: LonLat
    waypoints: List[LonLat] = Field(default_factory=list, max_length=settings.max_waypoints,
                                    description="Mandatory waypoints, visited in order")
    constraints: ConstraintSelection = Field(default_factory=ConstraintSelection)
    refinement_level: int = Field(default=1, ge=1, le=3)
    max_alternatives: int = Field(default=3, ge=1, le=3)
    persist: bool = True


class ValidateRequest(BaseModel):
    coordinates: List[LonLatPair] = Field(..., min_length=2, max_length=settings.max_validate_points)
    constraints: ConstraintSelection = Field(default_factory=ConstraintSelection)


class RerouteRequest(BaseModel):
    current_position: LonLat
    destination: LonLat
    waypoints: List[LonLat] = Field(default_factory=list, max_length=settings.max_waypoints)
    previous_route: Optional[List[LonLatPair]] = Field(min_length=2, default=None, max_length=settings.max_validate_points,
                                                        description="Remaining previous route geometry")
    previous_route_set_id: Optional[str] = None
    previous_candidate_id: Optional[str] = None
    constraints: ConstraintSelection = Field(default_factory=ConstraintSelection)
    speed_kn: Optional[float] = Field(default=None, gt=0, le=40)
    refinement_level: int = Field(default=1, ge=1, le=3)
    max_alternatives: int = Field(default=3, ge=1, le=3)
    persist: bool = True


class Passage(BaseModel):
    id: str
    name: str


class Candidate(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    rank: int
    label: str
    strategy: str
    method: str
    coordinates: List[List[float]]
    distance_km: float
    distance_nm: float
    traversed_passages: List[Passage]
    legs: List[Dict[str, Any]]
    validation: Dict[str, Any]
    warnings: List[str]
    explanation: List[str]


class CandidateSetResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    route_set_id: Optional[str] = None
    status: Literal["ok", "no_feasible_route"]
    reason_code: Optional[str] = None
    message: Optional[str] = None
    candidates: List[Candidate]
    rejected: List[Dict[str, Any]]
    snapping: List[Dict[str, Any]]
    warnings: List[str]
    constraints: Optional[Dict[str, Any]]
    versions: Dict[str, Any]
    data_limitations: List[str]
    requested_alternatives: int
    returned_alternatives: int
    fewer_alternatives_reason: Optional[str] = None
    timings_ms: Dict[str, float]
    comparison: Optional[Dict[str, Any]] = None


class ValidationResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    is_valid: bool
    total_distance_km: float
    segment_count: int
    invalid_segments: List[Dict[str, Any]]
    checks: Dict[str, Any]
    validator_version: str
    constraints: Optional[Dict[str, Any]] = None


# ---------------------------------------------------------------------- ports
PortCategory = Literal["container", "cargo", "energy-terminal", "naval", "fishing", "ferry", "river-port", "seaport"]


class PortOut(BaseModel):
    id: str
    name: str
    country: str
    lon: float
    lat: float
    region: str
    notes: Optional[str] = None
    country_code: Optional[str] = None
    sea: Optional[str] = None
    category: Optional[PortCategory] = None
    harbor_size: Optional[str] = None
    harbor_type: Optional[str] = None
    unlocode: Optional[str] = None
    wpi_number: Optional[int] = None
    alternate_name: Optional[str] = None
    also_known_as: Optional[List[str]] = None
    wikidata: Optional[str] = Field(default=None, description="Wikidata item of this port, when matched")
    website: Optional[str] = None
    image: Optional[str] = Field(default=None, description="Wikimedia Commons file name linked to the port entity")
    image_reviewed: Optional[bool] = Field(default=None, description="The image was checked by hand to show this port")
    commons_category: Optional[str] = None
    position_source: Optional[str] = None
    aliases: Optional[List[str]] = Field(default=None, description="Earlier ids that still resolve to this port")


class PortListResponse(BaseModel):
    catalogue_version: str
    provenance: str
    total: Optional[int] = Field(default=None, description="Matches before the limit was applied")
    ports: List[PortOut]


# --------------------------------------------------------------------- health
class ReadinessResponse(BaseModel):
    status: Literal["ready", "not_ready"]
    checks: Dict[str, Any]
    versions: Dict[str, Any]
