"""Request and response models for docs/API_CONTRACTS.md section 3."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_ROUTES, MAX_SEGMENTS = 5, 500
Classification = Literal["LOW", "MODERATE", "HIGH", "SEVERE"]
VesselType = Literal["container", "bulk_carrier", "tanker", "lng_carrier", "general_cargo", "ro_ro", "passenger", "other"]
Direction = Annotated[float, Field(ge=-360, le=360)]


class _In(BaseModel):
    # Unknown fields are rejected: a misspelled weather field would otherwise silently count as missing data.
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class VesselIn(_In):
    vessel_type: VesselType
    dwt_t: float | None = Field(None, gt=0, le=1_000_000)
    length_m: float | None = Field(None, gt=0, le=600)
    beam_m: float | None = Field(None, gt=0, le=100)
    design_draft_m: float | None = Field(None, gt=0, le=40)
    service_speed_kn: float = Field(gt=0, le=60)
    ref_speed_kn: float | None = Field(None, gt=0, le=60)
    ref_consumption_tpd: float | None = Field(None, gt=0, le=1000)
    load_factor: float | None = Field(None, ge=0, le=1)


class SegmentIn(_In):
    index: int = Field(ge=0, le=1_000_000)
    lon: float = Field(ge=-360, le=360)
    lat: float = Field(ge=-90, le=90)
    heading_deg: Direction
    distance_nm: float = Field(ge=0, le=25_000)
    speed_kn: float = Field(gt=0, le=60, description="Speed through water")
    month: int = Field(ge=1, le=12)
    wave_height_m: float | None = Field(None, ge=0, le=40)
    wave_period_s: float | None = Field(None, ge=0, le=40)
    wave_direction_deg: Direction | None = None
    wind_speed_ms: float | None = Field(None, ge=0, le=120)
    wind_gust_ms: float | None = Field(None, ge=0, le=150)
    wind_direction_deg: Direction | None = None
    current_speed_ms: float | None = Field(None, ge=0, le=15)
    current_direction_deg: Direction | None = None
    visibility_m: float | None = Field(None, ge=0, le=1_000_000)
    security_level: int | None = Field(None, ge=0, le=4)
    in_restricted_passage: bool | None = None


class RouteIn(_In):
    candidate_id: str = Field(min_length=1, max_length=200)
    segments: list[SegmentIn] = Field(min_length=1, max_length=MAX_SEGMENTS)

    @model_validator(mode="after")
    def _unique_indexes(self):
        if len({s.index for s in self.segments}) != len(self.segments):
            raise ValueError("segment indexes must be unique within a route")
        return self


class PredictRequest(_In):
    vessel: VesselIn
    routes: list[RouteIn] = Field(min_length=1, max_length=MAX_ROUTES)

    @model_validator(mode="after")
    def _unique_candidates(self):
        if len({r.candidate_id for r in self.routes}) != len(self.routes):
            raise ValueError("candidate_id must be unique")
        return self


class _Out(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Contribution(_Out):
    feature: str
    label: str
    contribution: float


class RiskSegment(_Out):
    index: int
    score: float = Field(ge=0, le=100)
    low: float = Field(ge=0, le=100)
    high: float = Field(ge=0, le=100)
    classification: Classification
    contributions: list[Contribution]


class RouteRisk(_Out):
    score: float = Field(ge=0, le=100)
    low: float = Field(ge=0, le=100)
    high: float = Field(ge=0, le=100)
    classification: Classification
    segments: list[RiskSegment]
    explanation: list[str]


class FuelSegment(_Out):
    index: int
    value_t: float | None


class RouteFuel(_Out):
    value_t: float | None
    low_t: float | None
    high_t: float | None
    method: str
    segments: list[FuelSegment]
    assumptions: list[str]


class RouteOut(_Out):
    candidate_id: str
    risk: RouteRisk
    fuel: RouteFuel
    data_coverage: float = Field(ge=0, le=1)
    warnings: list[str]


class ModelInfo(_Out):
    name: str
    version: str
    training_data: Literal["SYNTHETIC"]
    trained_at: str
    validated: Literal[False]
    notice: str


class ModelsOut(_Out):
    risk: ModelInfo
    fuel: ModelInfo


class PredictResponse(_Out):
    routes: list[RouteOut]
    models: ModelsOut
