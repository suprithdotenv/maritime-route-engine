# System architecture

The whole platform. Internals of the route engine are in [ARCHITECTURE.md](ARCHITECTURE.md), payloads in
[API_CONTRACTS.md](API_CONTRACTS.md), the reasons for the main choices in [DECISIONS.md](DECISIONS.md).

```
Browser ── HTTPS ──▶ Caddy ──▶ web (nginx, static UI)
                                 ├─ /api/platform/v1 ──▶ platform (FastAPI, :8081) ──▶ PostgreSQL
                                 │                          ├──▶ engine  /api/v1/routes/candidates, /environment
                                 │                          └──▶ ml      /v1/predict   (never public)
                                 └─ /api/v1 ───────────▶ engine (FastAPI, :8000, ~4.5 GB) ──▶ Open-Meteo (optional)
```

| Service | Owns | State |
|---|---|---|
| `frontend/` | Landing `#/`, public planner `#/plan`, operations `#/ops` | Access token in memory, refresh token in an HttpOnly cookie |
| `backend/` | Accounts, vessels, voyages, plans, decisions, monitoring | PostgreSQL |
| `ml-service/` | Risk and fuel predictions from models trained on synthetic data | Model files in the image |
| `app/` | Route geometry, land checks, weather access | Dataset (read-only), SQLite |

## Planning a voyage
1. The engine returns up to three routes, each checked against the coastline polygons.
2. Each route is cut into segments of about 120 nm. Forecast samples are mapped onto them, taking the most adverse value.
   Missing values stay null.
3. Segments are intersected with the curated security areas.
4. One call to the ML service predicts risk and fuel for every route.
5. The decision engine applies hard limits (waves above the vessel's limit, security level 4, SEVERE risk), scores what is
   left by the user's priorities, and explains the result.
6. The plan is stored and never changed. Ranking again creates a new plan from the same predictions.

The user must acknowledge the limitations to select a route, and must give a reason for choosing another than the
recommended one.

## When something is missing
| Failure | Result |
|---|---|
| Route engine down or busy | 503 with a clear code. No plan |
| Weather missing | Plan marked degraded, conditions null, confidence lowered. When coverage differs between routes, safety is compared on the worst case |
| ML service down | Risk unknown and not scored. Fuel falls back to the vessel's cube-law baseline, labelled as such |
| Platform or database down | The public planner keeps working |

## Monitoring
Every active voyage is re-evaluated hourly from the last reported position, or from a dead-reckoned one marked ESTIMATED when
the report is older than 6 hours. There is one unresolved alert per type; a more severe or clearly worse condition replaces it with a new one.
Each alert stores the condition under which it may close, so missing forecasts, stale reports or a shifting baseline never
close it. Delay alerts need a fresh report with a usable speed. There is no AIS feed.

## Scaling
The platform runs as one process because rate limits and calculation slots are in memory. The engine computes one route at
a time; capacity grows by adding replicas of about 4.5 GB each.
