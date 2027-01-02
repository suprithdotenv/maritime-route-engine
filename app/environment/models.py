"""Environmental data contracts (Phase 2). Every value carries provenance and a quality flag.
Missing data is represented as value=None with quality="missing" — never as zero."""
from dataclasses import dataclass, field, asdict
from datetime import datetime
from typing import Optional

QUALITY = ("ok", "missing", "stale", "interpolated", "error", "not_configured")

# Canonical variables (SI units internally). Direction conventions are explicit per variable.
VARIABLES = {
    "wave_height": {"units": "m", "description": "Significant wave height"},
    "wave_direction": {"units": "deg", "description": "Mean wave direction, direction waves come FROM (meteorological)"},
    "wave_period": {"units": "s", "description": "Mean wave period"},
    "current_speed": {"units": "m/s", "description": "Ocean surface current speed"},
    "current_direction": {"units": "deg", "description": "Direction the current flows TOWARDS (oceanographic)"},
    "wind_speed_10m": {"units": "m/s", "description": "Wind speed at 10 m"},
    "wind_direction_10m": {"units": "deg", "description": "Direction wind comes FROM (meteorological)"},
    "wind_gusts_10m": {"units": "m/s", "description": "Maximum wind gust at 10 m in the preceding hour"},
    "visibility": {"units": "m", "description": "Horizontal visibility"},
}


@dataclass
class RouteSample:
    index: int
    lon: float
    lat: float
    distance_from_start_km: float
    eta: datetime                      # estimated time at this sample (assumption documented by the sampler)


@dataclass
class ConditionValue:
    sample_index: int
    lon: float
    lat: float
    valid_time: datetime
    variable: str
    value: Optional[float]
    units: str
    provider: str
    product: str
    retrieved_at: datetime
    quality: str = "ok"
    issue_time: Optional[datetime] = None
    note: str = ""

    def to_dict(self):
        d = asdict(self)
        for k in ("valid_time", "retrieved_at", "issue_time"):
            if d[k] is not None:
                d[k] = d[k].isoformat()
        return d


@dataclass
class ProviderStatus:
    name: str
    configured: bool
    licence: str
    commercial_use: str
    attribution: str
    notes: list = field(default_factory=list)
