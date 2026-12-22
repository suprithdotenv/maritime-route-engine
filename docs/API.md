# VoyageIQ API

Base path `/api/v1`. JSON in and out. Coordinates are WGS-84 `{"lon": …, "lat": …}` (lon −180…180, lat
−90…90); distances in km and nautical miles. The interactive OpenAPI schema is at `/docs` and `/openapi.json`
(served in development; off by default in production — `VOYAGEIQ_ENABLE_API_DOCS=true` enables them). The legacy MVP endpoints (`POST /route`, `/api/route`,
`GET /health`) are kept for compatibility; new clients should use `/api/v1`.

## Endpoints

### Service
| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/live` | Liveness: the process answers. Never waits for routing. Not rate-limited. |
| GET | `/api/v1/health` | Readiness: `200 {"status":"ready"}` when routes can be served, else `503` with `engine_state` (`starting`, `loading`, `failed`) and `engine_reason_code` (see DATA_PIPELINE.md), plus queue depth. Not rate-limited. |
| GET | `/api/v1/meta` | Request limits, `write_access` mode, supported passages and notes. |
| GET | `/api/v1/ports`, `/api/v1/ports/{id}` | Port catalogue (25 ports). |

### Routing
| Method | Path | Description |
|---|---|---|
| POST | `/api/v1/routes/candidates` | Up to 3 validated alternatives origin → destination. |
| POST | `/api/v1/routes/validate` | Check an existing polyline (≤ 20,000 points) against water and zones. |
| POST | `/api/v1/routes/reroute` | New alternatives from a position at sea to the destination of a stored route set. |
| POST | `/api/v1/routes/evaluate` | Baseline ETA, fuel and CO₂ estimates for a stored route set for a vessel (`vessel_id` or inline `vessel`). |
| GET | `/api/v1/routes/sets/{id}` | A stored route set (kept `VOYAGEIQ_ROUTE_SET_RETENTION_HOURS`, default 72 h, unless a voyage references it). |

`POST /api/v1/routes/candidates`:

```json
{
  "origin": {"lon": 72.85, "lat": 18.95},
  "destination": {"lon": 29.9, "lat": 31.2},
  "waypoints": [],
  "max_alternatives": 3,
  "refinement_level": 1,
  "persist": true,
  "constraints": {
    "use_saved_zones": true,
    "inline_zones": [{"name": "Suez closed", "kind": "circle", "center": [32.45, 30.3], "radius_km": 40}]
  }
}
```

Response (abridged): `status` (`ok` or `no_feasible_route`), `reason_code` and `message` when infeasible,
`candidates[]` each with `label`, `distance_km`, `distance_nm`, `coordinates`, `traversed_passages[]`,
`validation`, `warnings[]`; top-level `warnings[]` (e.g. Panama notice, alternatives dropped for time),
`timings_ms`, `route_set_id` when `persist` is true. A route that cannot be found is **not** an HTTP error:
it is `200` with `status: "no_feasible_route"` and one of `PORT_NOT_SNAPPABLE` (point inland),
`PORT_NOT_CONNECTABLE` (cannot reach open water), `CONSTRAINT_CONFLICT` (zones block every path),
`NO_FEASIBLE_ROUTE`, `TOO_LONG`, `VALIDATION_FAILED`.

### Constraints (exclusion zones)
| Method | Path | Access |
|---|---|---|
| POST | `/api/v1/constraints/exclusion-zones/preview` | Anyone: validates a zone definition and returns its geometry without storing it. |
| GET | `/api/v1/constraints/exclusion-zones[/{id}[/events]]` | Anyone (read). |
| POST, PATCH, DELETE | `/api/v1/constraints/exclusion-zones[/{id}]` | Operator (see Access). Shared zones apply to everyone's routes when `use_saved_zones` is true. |

Zone kinds: `polygon` (`coordinates` ring) or `circle` (`center`, `radius_km`), optional `effective_from` /
`effective_to`. Up to 50 `inline_zones` per request.

### Vessels and voyages
| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/vessels[/{id}]` | Anyone (read). |
| POST, PUT, DELETE | `/api/v1/vessels[/{id}]` | Operator. |
| any | `/api/v1/voyages/**` | Operator (create, versions, submit, approve, reject, read). |

### Environment (optional)
`GET /api/v1/environment/providers`, `POST /api/v1/environment/route-conditions` — weather along a route from
Open-Meteo when enabled (`VOYAGEIQ_OPEN_METEO_MODE`); disabled by default.

## Access

`VOYAGEIQ_WRITE_ACCESS` controls changes to shared records:
- `token` (production default): send `Authorization: Bearer <VOYAGEIQ_ADMIN_TOKEN>`. Missing → `401`,
  wrong → `403 WRITE_ACCESS_REQUIRED`.
- `disabled`: all such writes → `403 WRITES_DISABLED`.
- `open`: anyone may write (development only; refused at startup in production).

Routing, validation, previews and reads never need a token.

## Errors

Every non-2xx response under `/api/v1` has the same envelope, and every response carries `X-Request-ID`
(send your own to correlate):

```json
{"error": {"code": "RATE_LIMITED", "message": "…", "details": {"retry_after_s": 14, "scope": "route"},
           "request_id": "6840bf1a422840c8872469c314ccab0d"}}
```

| HTTP | Code | When | Client action |
|---|---|---|---|
| 401/403 | `WRITE_ACCESS_REQUIRED`, `WRITES_DISABLED` | Shared-record write without permission | Use inline zones/vessels |
| 404 | `NOT_FOUND` | Unknown id or path | — |
| 405 | `METHOD_NOT_ALLOWED` | | — |
| 409 | `CONFLICT`, `INVALID_STATE`, `ROUTE_NO_LONGER_VALID` | Voyage workflow conflicts | Reload |
| 413 | `PAYLOAD_TOO_LARGE` | Body > 2 MiB (`VOYAGEIQ_MAX_BODY_BYTES`), also for chunked bodies | Send less |
| 422 | `VALIDATION_ERROR`, `INVALID_GEOMETRY`, `ACKNOWLEDGEMENT_REQUIRED` | Bad input; `details.errors` lists fields | Fix input |
| 429 | `RATE_LIMITED` | Per-IP limit hit; `Retry-After` header | Wait `Retry-After` s |
| 500 | `INTERNAL_ERROR` | Bug; no internals exposed | Report the request id |
| 503 | `ENGINE_NOT_READY` | Dataset still loading; `Retry-After: 10` | Retry |
| 503 | `ENGINE_UNAVAILABLE` | Startup failed (`details.reason_code`) | Operator must fix data |
| 503 | `ENGINE_BUSY` | Route queue full or waited > 75 s; `Retry-After` | Retry after the delay |
| 503 | `ROUTE_TIMEOUT` | Computation exceeded the 60 s budget (`details.stage`) | Move points to open water, fewer waypoints/alternatives |

Legacy endpoints return FastAPI's `{"detail": …}` for compatibility.

## Limits (defaults)

| Limit | Default | Setting |
|---|---|---|
| Route requests (candidates, reroute, validate, evaluate, legacy /route) per IP | 30 / min | `VOYAGEIQ_ROUTE_RATE_LIMIT_PER_MINUTE` |
| All API requests per IP (except live/health) | 600 / min | `VOYAGEIQ_API_RATE_LIMIT_PER_MINUTE` |
| Shared-record writes per IP | 60 / min | `VOYAGEIQ_WRITE_RATE_LIMIT_PER_MINUTE` |
| Concurrent computations per process | 1 (+ 8 queued, 75 s max wait) | `VOYAGEIQ_ROUTE_QUEUE_MAX`, `VOYAGEIQ_ROUTE_QUEUE_TIMEOUT_S` |
| Route computations per client in flight or queued | 1 → `429`, scope `route concurrency` | `VOYAGEIQ_ROUTE_CLIENT_CONCURRENCY` |
| Engine time per client | 120 s per 10 min → `429`, scope `route compute time`, `Retry-After` | `VOYAGEIQ_ROUTE_CLIENT_COMPUTE_SECONDS_PER_10MIN` |
| Harbour search per arbitrary point | 30 s (then `PORT_NOT_CONNECTABLE`) | `VOYAGEIQ_CONNECTOR_SEARCH_BUDGET_S` |
| `/routes/validate` total length | 200,000 km (`422 INVALID_GEOMETRY`; also in `/meta` as `max_validate_km`) | — |
| Compute budget per request | 60 s | `VOYAGEIQ_ROUTE_COMPUTE_BUDGET_S` |
| Body size | 2 MiB | `VOYAGEIQ_MAX_BODY_BYTES` |
| Waypoints / alternatives / inline zones / validate points | 10 / 3 / 50 / 20,000 | fixed |

Typical latency on the reference machine: 0.1–5 s for catalogue ports, 1–13 s measured for a cold arbitrary
coastal point (capped at 30 s per point and 60 s per request; see PRODUCTION_TEST_RESULTS.md). Clients should allow ≥ 150 s for route calls
(queueing + budget) — the bundled UI does.
