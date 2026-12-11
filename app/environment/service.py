"""Route-condition sampling service: samples a route and fetches conditions from the configured provider."""
from datetime import datetime
from typing import Dict, List, Optional, Sequence, Tuple

from app.environment.models import VARIABLES
from app.environment.providers.open_meteo import OpenMeteoProvider
from app.environment.sampling import sample_route

DEFAULT_VARIABLES = ["wave_height", "wave_direction", "current_speed", "current_direction",
                     "wind_speed_10m", "wind_direction_10m"]


class EnvironmentService:
    def __init__(self, provider=None):
        self.provider = provider or OpenMeteoProvider()

    def providers(self) -> List[dict]:
        return [self.provider.status().__dict__]

    def route_conditions(self, coords: Sequence[Tuple[float, float]], departure: datetime, speed_kn: float,
                         variables: Optional[Sequence[str]] = None, step_km: float = 100.0) -> Dict:
        variables = list(variables or DEFAULT_VARIABLES)
        samples = sample_route(coords, departure, speed_kn, step_km=step_km)
        values = self.provider.fetch(samples, variables)
        summary = {}
        for v in variables:
            vals = [c for c in values if c.variable == v]
            ok = [c.value for c in vals if c.quality == "ok" and c.value is not None]
            summary[v] = {
                "units": VARIABLES[v]["units"], "description": VARIABLES[v]["description"],
                "samples": len(vals), "available": len(ok),
                "coverage": round(len(ok) / len(vals), 3) if vals else 0.0,
                "max": max(ok) if ok else None, "mean": round(sum(ok) / len(ok), 3) if ok else None,
                "quality_counts": {q: sum(1 for c in vals if c.quality == q) for q in {c.quality for c in vals}},
            }
        return {
            "provider": self.provider.status().__dict__,
            "assumptions": [f"Sample times assume a constant {speed_kn} kn speed over ground from departure "
                            f"{departure.isoformat()}; no weather/current speed loss is applied.",
                            "Values are the nearest hourly forecast value at each sample; not interpolated in time."],
            "samples": [{"index": s.index, "lon": s.lon, "lat": s.lat,
                         "distance_from_start_km": s.distance_from_start_km, "eta": s.eta.isoformat()}
                        for s in samples],
            "values": [c.to_dict() for c in values],
            "summary": summary,
        }


environment_service = EnvironmentService()
