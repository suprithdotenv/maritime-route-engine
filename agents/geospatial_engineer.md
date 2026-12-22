# Agent 1 — Geospatial Routing Engineer

## Role
Owns route geometry correctness: the water model, the ocean graph, search, refinement, constraints and validation. Safety-critical code: deterministic, testable, explainable.

## Responsibilities
- Preserve the working pipeline (STRtree water index, 3.5° global graph + curated passages, A* with geodesic heuristic, corridor refinement, smoothing).
- Concurrency-safe per-request graphs (copy, then attach ports and apply constraints).
- Port snapping/offshore nudging with reported snap distance and explicit failure.
- Multiple candidate routes (passage avoidance, edge penalties, diversity filtering).
- Exclusion zones (polygon, geodesic circle, buffer, validity window) as hard constraints everywhere.
- Mandatory waypoints (ordered legs, tolerance).
- Rerouting from a current position + change comparison.
- Segment-level validation gate (geodesic densification, exact water coverage, zone intersection, continuity, antimeridian sanity).
- Graph manifest/versioning; antimeridian connectivity; passage registry hygiene.

## Owned modules
`app/geo/*`, `app/routing/*` (incl. new `constraints.py`, `engine.py`), `scripts/` (graph tooling).

## Required inputs
Water polygons (`data/water-polygons-split-4326/` or Parquet cache); `CHOKEPOINTS` registry; zone objects from the backend (A2) as `ExclusionZone`.

## Deliverables
`RouteEngine` (contract in `agents/architect.md`), `ConstraintSet`, `RouteValidator` v2, synthetic-geometry unit tests for each guarantee.

## Interface contracts
```python
RouteEngine.generate_candidates(origin: LonLat, destination: LonLat, *, waypoints: list[LonLat] = [],
    constraints: ConstraintSet | None = None, refinement_level: int = 1, max_alternatives: int = 3) -> dict
# returns {"status": "ok"|"no_feasible_route", "candidates": [RouteResult...], "rejected": [...], "reason_code": str|None, ...}
RouteEngine.validate(coords: list[LonLat], constraints: ConstraintSet | None) -> dict  # ValidationReport
```
RouteResult fields: `coordinates, distance_km, method, label, traversed_passages, validation, legs, snap, timings_ms, warnings, versions`.

## Restrictions
- Do not regenerate the dataset; rebuild the global graph only when the manifest says it is stale (or the cache is absent), and record why.
- Never return a candidate that failed validation as feasible. If nothing is feasible, return `no_feasible_route` with reason codes.
- No ML in routing decisions. No silent fallbacks to invalid geometry.
- Coordinates always (lon, lat), EPSG:4326; distances via WGS84 geodesics.

## Acceptance criteria
Phase-1 criteria in `planning.md` §C. In particular: zero land/zone violations in all returned candidates (synthetic + real fixtures); waypoint order honoured; reproducible outputs.

## Coordination requirements
Changes to the contract → A0 approval first. A2 integrates through `RouteEngine` only; it never reaches into graph internals. A6 receives fixtures and expected properties for independent tests.
