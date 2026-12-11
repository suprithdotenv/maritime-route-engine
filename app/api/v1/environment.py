"""/api/v1/environment — Phase 2 environmental conditions along a route."""
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.api.errors import ApiError
from app.api.v1.router import ERR, rate_limit
from app.api.v1.schemas import LonLatPair
from app.environment.models import VARIABLES
from app.environment.service import EnvironmentService, environment_service

router = APIRouter(prefix="/api/v1/environment", tags=["environment"], responses=ERR)


def get_environment() -> EnvironmentService:
    return environment_service


class RouteConditionsRequest(BaseModel):
    coordinates: List[LonLatPair] = Field(..., min_length=2, max_length=20000)
    departure_time: datetime
    speed_kn: float = Field(..., gt=0, le=40)
    variables: Optional[List[str]] = None
    step_km: float = Field(default=100.0, ge=10, le=1000)



@router.get("/providers")
def providers(env: EnvironmentService = Depends(get_environment)):
    return {"providers": env.providers(), "variables": VARIABLES}


@router.post("/route-conditions", dependencies=[Depends(rate_limit)])
def route_conditions(body: RouteConditionsRequest, env: EnvironmentService = Depends(get_environment)):
    """Sample the route and fetch conditions. Gaps are reported as quality=missing/error/not_configured,
    never as zero values."""
    if body.variables:
        bad = [v for v in body.variables if v not in VARIABLES]
        if bad:
            raise ApiError(422, "VALIDATION_ERROR", "Unsupported variables.", {"variables": bad})
    dep = body.departure_time if body.departure_time.tzinfo else body.departure_time.replace(tzinfo=timezone.utc)
    return env.route_conditions([tuple(c) for c in body.coordinates], dep, body.speed_kn, body.variables,
                                body.step_km)
