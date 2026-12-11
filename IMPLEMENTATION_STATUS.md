# VoyageIQ — Implementation Status

_Maintained by A0 (Architect). Last updated: 2026-12-11. Branch: `feature/phase1-routing-foundation`._

Status words: **DONE** means it works and is covered by tests. **PARTIAL** means it works with stated gaps. **TODO**. **BLOCKED**.

## Phase 1: Geographic and Operational Routing Foundation

| ID | Item | Status | Evidence / notes |
|---|---|---|---|
| P1-AUD-1 | Codebase audit | DONE | `CODEBASE_AUDIT.md` |
| P1-ENV-1 | Local environment + dataset | IN_PROGRESS | Python 3.12 venv ready. OSM water polygons are downloading (≈910 MB) and are needed for the real-data suite. |
| P1-GEO-1 | Concurrency-safe per-request graphs | DONE | `GlobalRoutingGraph.request_graph()` copies the graph. Test `test_shared_graph_is_not_mutated`. |
| P1-GEO-2 | Validation gate (refined → validated coarse → `no_feasible_route`) | DONE | `RouteEngine._finalize`. The legacy `/route` now returns `route_found=false` instead of an invalid route plus a warning. |
| P1-GEO-3 | Honest snapping with reported distance and method | DONE | `SpatialIndex.snap` returns `SnapResult`. The unchecked boundary fallback was removed. |
| P1-GEO-4 | Vectorised STRtree water tests | DONE | `points_in_water` |
| P1-GEO-5 | Exact segment water check (split-tile seams handled) | DONE | `segment_in_water_exact`. Tests: thin land strip, seam union. |
| P1-GEO-6 | Antimeridian edges, corridor-edge validation, graph manifest | DONE (synthetic) | Graph v2 plus `global_graph.manifest.json`. A real-data rebuild is still pending until the dataset arrives. |
| P1-GEO-7/8 | Exclusion zones (polygon, geodesic circle, metric buffer, validity window) as hard constraints | DONE | `app/routing/constraints.py`. Enforced on graph edges and nodes, port connectors, refinement nodes and edges, smoothing shortcuts, and final validation. |
| P1-GEO-9 | Mandatory waypoints (ordered legs) | DONE | `test_mandatory_waypoint_order` |
| P1-GEO-10 | ≤3 diverse alternatives with explanations | DONE | Passage avoidance, two rounds of edge penalties, and a diversity filter. Fewer than three are returned honestly, with reasons. |
| P1-GEO-11 | Rerouting from current position, with comparison | DONE | `RouteEngine.reroute`. The delay is reported only when the user gives a speed. |
| P1-GEO-12 | Passage traversal from edge attributes (not bounding boxes) | DONE | `passages_on_path` |
| P1-API-1 | `/api/v1` with error envelope and request IDs | DONE | `app/api/v1/router.py`, `app/api/errors.py`. 10 contract tests. |
| P1-API-2 | SQLAlchemy and Alembic (SQLite default, Postgres via env) | DONE | Migration `0001_phase1` is applied at startup. |
| P1-API-3 | Port catalogue with provenance | PARTIAL | Seed list of 25 approximate ports. An authoritative source (WPI / UN/LOCODE) is TODO. |
| P1-API-4 | Readiness health, restricted CORS, no leaked exception text | DONE | `/api/v1/health` returns 503 until the engine is loaded. |
| P1-API-5 | Rate limiting on expensive endpoints, plus audit events | DONE | In-process limiter. The zone audit trail is in the `constraint_events` table. |
| P1-FE-1..5 | Planning workspace on the v1 API | IN_PROGRESS | Assigned to A5. |
| P1-QA-1..3 | Independent QA and real-data regression | TODO | Waits for the dataset and the frontend. |

## Phase 2: Environmental intelligence (foundation)
| ID | Item | Status | Evidence / notes |
|---|---|---|---|
| P2-ENV-1 | Provider interface + `ConditionValue` with provenance and quality | DONE | `app/environment/models.py` |
| P2-ENV-2 | Open-Meteo adapter (timeouts, retries, cache, null → missing) | DONE, disabled by default | Free tier is non-commercial only. Enable via `VOYAGEIQ_OPEN_METEO_MODE`. Tests use MockTransport. |
| P2-ENV-3/4 | Route time sampling + summaries via `/api/v1/environment/route-conditions` | DONE | The constant-speed assumption is stated in the response. |
| P2-ENV-5/6, P2-FE-1 | Snapshot persistence, second provider, UI overlays | TODO | |

## Phase 3: Vessel-aware estimates (baselines)
| ID | Item | Status | Evidence / notes |
|---|---|---|---|
| P3-VES-1 | Vessel registry (`vessels` table, migration 0002, `/api/v1/vessels`) | PARTIAL | API done (with IMO check digit). UI TODO. |
| P3-PRED-1 | ETA: distance/STW, with optional along-track current correction | DONE | The low/high range is a sensitivity range, not a calibrated interval. |
| P3-PRED-2 | Fuel (cube law from the vessel's own reference point) + CO₂ (IMO Cf) | PARTIAL | Abstains without a reference point. No interval and no cost model yet. |
| P3-GATE-1, P3-DATA-1 | Dimension gates, outcome data schema | TODO | |

Phases 4–6: TODO, in dependency order (see `planning.md`). No ML models exist, and none will be claimed until there is real voyage-outcome data.

## Known limitations (stated honestly)
- The water model is OSM coastline polygons. It has no bathymetry, traffic separation schemes (TSS), aids to navigation or legal restrictions. The product is **not for navigation**.
- The Panama Canal is not represented (locks and freshwater). Routes between its two sides go around the continent or fail.
- Zones crossing the antimeridian, or reaching the poles, are rejected with `UNSUPPORTED_GEOMETRY`.
- The actor identity in the audit is an **unverified** header until Phase 6 authentication.
- Ranking is by geographic distance only. Weather, fuel and risk come in Phases 2–4.
