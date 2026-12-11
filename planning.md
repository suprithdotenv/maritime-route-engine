# VoyageIQ — Master Implementation Plan

> Owner: Agent 0 (Principal Architect) · Created 2026-12-11 · Living document. Update task statuses as work lands.
> Primary specification: `docs/VoyageIQ_Complete_Product_and_Technical_Roadmap.pdf` ("Roadmap").
> Current-state evidence: `CODEBASE_AUDIT.md`. Research background: `docs/VOYAGEIQ_COMPLETE_TECHNICAL_DOCUMENTATION.md`.
> Live progress: `IMPLEMENTATION_STATUS.md`. Agent charters: `agents/*.md`.

**Core principle (Roadmap p.1):** the geospatial engine decides where a route *can* go; maritime data describes conditions; predictive models estimate consequences; a constrained optimizer compares alternatives; **a qualified human approves**. Later phases must never weaken earlier guarantees.

---

## A. Product requirements

### A.1 Objectives
1. Generate geographically feasible, validated ocean routes between ports.
2. Offer **up to three operationally distinct** alternatives, and say honestly when fewer exist.
3. Enforce user and official constraints: exclusion zones (polygon/circle, buffer, validity window) and mandatory waypoints.
4. Evaluate routes against time-dependent weather and currents (Phase 2), vessel characteristics, ETA and fuel (Phase 3), and risk evidence (Phase 4).
5. Support controlled rerouting with a route-change comparison and human approval.
6. Monitor active voyages via AIS (Phase 5), and support fleet operations, analytics and governance (Phase 6).

### A.2 Personas (Roadmap §1)
| Persona | Job | Phase-1 value |
|---|---|---|
| Fleet/voyage operator | Balance time, fuel, cost, risk | Alternatives, exclusion zones, comparison |
| Master/navigation officer | Review plan, hazards, assumptions | Validated geometry, waypoints, validation report, data limits |
| Charterer/cargo planner | ETA, schedule, cost | Distance deltas now; ETA from Phase 3 |
| Performance/sustainability team | Planned vs actual | Phase 5–6 |

### A.3 Core workflows
1. **Plan:** choose ports and vessel → generate candidates → inspect validation and explanations → compare → (Phase 4+) submit for approval.
2. **Constrain:** draw a zone or add a waypoint → backend validates and stores it (versioned, audited) → regenerate → change comparison.
3. **Reroute:** from the current position under new constraints → candidates + comparison with the previous plan.
4. **Monitor (Phase 5):** AIS track vs plan → deviation and ETA alerts → acknowledge → re-evaluate.

### A.4 Functional requirements (Phase 1 subset, testable)
- FR-1 Port catalogue API with provenance (`GET /api/v1/ports`).
- FR-2 Candidate generation (`POST /api/v1/routes/candidates`): ≤ 3 distinct validated routes, each with distance, method, versions, validation summary, traversed passages, warnings, timing and explanation.
- FR-3 Structured no-feasible-route result with machine-readable reason codes.
- FR-4 Exclusion zones: polygon or circle, buffer_km, valid_from/valid_to, source_type (`user` | `official` | `system_candidate`), persisted with an audit trail; applied as **hard constraints** in graph search, refinement, smoothing and final validation.
- FR-5 Mandatory waypoints, visited in order within a reported tolerance.
- FR-6 Reroute from a current position with a comparison against the previous route.
- FR-7 Standalone route validation (`POST /api/v1/routes/validate`).
- FR-8 Reproducibility metadata: dataset fingerprint, graph version, algorithm version, request hash.

### A.5 Non-functional requirements
- **Correctness first:** no route is returned as feasible unless every segment passes land and constraint validation (Roadmap Phase 1 acceptance).
- **Concurrency-safe** request handling (no shared mutable graph state).
- **Determinism:** same inputs + data/graph/algorithm versions → same output (within numerical tolerance).
- **Latency (Phase 1 target):** single route p50 < 5 s, 3 candidates p50 < 15 s on a laptop-class CPU (to be measured).
- **Testability:** core geometry logic testable on synthetic geometry in < 30 s, without the 1 GB dataset.
- **Transparency:** every response carries data limitations ("not for navigation"), freshness (Phase 2+) and versions.

### A.6 Production constraints and safety boundary (Roadmap §14)
OSM-derived water polygons are a geographic foundation, **not** a navigational chart: no depths, UKC, TSS, wrecks, notices or legal restrictions. Every route response includes this limitation. VoyageIQ is a planning and decision-support prototype. Approval requires a human (Phase 4+). Hard restrictions are never silently bypassed.

### A.7 External dependencies
| Dependency | Phase | Status |
|---|---|---|
| osmdata water polygons (ODbL) | 1 | In use; attribution required |
| Basemap tiles (Esri/OSM) | 1 | In use; terms review pending (task P6-LEG-1) |
| Weather/waves: NOAA GFS-Wave, ECMWF open data (CC-BY-4.0), Open-Meteo (non-commercial free tier) | 2 | To evaluate/integrate behind adapters |
| Currents: Copernicus Marine (account required), Open-Meteo marine currents | 2 | To evaluate |
| Vessel particulars (operator-supplied) | 3 | User input; no external registry yet |
| Navigational warnings (NAVAREA/NGA MSI, national) | 4 | To evaluate (terms, formats) |
| AIS (aisstream.io beta, commercial vendors) | 5 | Requires credentials; adapter + config only until supplied |

---

## B. Current vs target architecture

### B.1 Existing (verified, see audit)
FastAPI monolith (`app/`) → `RoutingService` → (`SpatialIndex` over ~53k OSM water polygons, `GlobalRoutingGraph` 3.5° lattice + 6 curated passages, `RegionalRouteRefiner` 1.2/0.7/0.4°, `RouteValidator` with sampled checks). React + Leaflet frontend calling `/api/route/debug`. No DB.

### B.2 Target (Roadmap §2, staged)
```mermaid
flowchart TB
    UI["React + Leaflet workspace<br/>(MapLibre/deck.gl evaluated for Phase 2 overlays)"]
    subgraph API["FastAPI /api/v1 (modular monolith)"]
        PORTS[ports] --- ROUTES[routing] --- CONS[constraints] --- VES[vessels P3]
        ENVAPI[environment P2] --- PRED[predictions P3] --- OPT[optimization P2-3]
        MON[monitoring P5] --- ALERT[alerts P4-5] --- APPR[approvals P4]
    end
    subgraph Core["Domain core (in-process)"]
        GEO["Geospatial engine<br/>SpatialIndex · GlobalGraph · Refiner · Validator"]
        CST["Constraint engine<br/>zones · waypoints · passage rules"]
        ENV["Environmental sampler (P2)"]
        PM["Prediction services (P3)<br/>baselines → ML"]
        OPTI["Optimizer: Pareto + diversity (P2-3)"]
    end
    subgraph Data
        DB[("SQLite (dev) / PostgreSQL (prod)<br/>SQLAlchemy + Alembic")]
        FILES[("data/: water polygons, graph cache + manifest")]
        OBJ[("Forecast snapshots (P2): files/object store")]
    end
    subgraph Workers["Background jobs (P2+)"]
        ING["Provider ingestion"] --- MONW["AIS monitor (P5)"]
    end
    UI --> API --> Core --> FILES
    API --> DB
    ENV --> OBJ
    ING --> OBJ
    MONW --> DB
```

### B.3 Preserve / modify / introduce
| Preserve (working, keep) | Modify | Introduce |
|---|---|---|
| Water-polygon loader + Parquet cache; STRtree; geodesic utilities; A* with geodesic heuristic; chokepoint corridors; refinement + smoothing algorithm; legacy endpoints (`/route`, `/route/debug`, `/health`, `/`) for the existing UI | `SpatialIndex` (vectorized point tests, exact segment check, honest snap result); `GlobalRoutingGraph` (antimeridian edges, corridor-edge validation, versioned manifest); refiner (constraint callback, antimeridian-safe); `RoutingService` (per-request graph copy, validation **gate**, error codes); traversal detection (node attributes instead of bboxes); `/health` (real readiness) | `app/routing/constraints.py` (zones, circles, buffers, checks); `app/routing/engine.py` (legs, waypoints, alternatives, reroute); `/api/v1` routers; SQLAlchemy models + Alembic; port catalogue JSON with provenance; synthetic-geometry unit tests |

**Explicit non-changes (with reasons):** no MapLibre migration in Phase 1 (Leaflet works; revisit when Phase-2 raster/particle overlays need WebGL). No PostGIS yet (zone geometry is small; in-memory STRtree is enough; Roadmap §11 says add PostGIS when needed). No microservices. No graph-format migration beyond adding a manifest (pickle stays an internal trusted artefact, documented risk).

---

## C. Six-phase implementation plan

Notation: owners are agent IDs (A0 Architect, A1 Geospatial, A2 Backend, A3 Maritime Data, A4 ML, A5 Frontend, A6 QA).

### Phase 1 — Reliable geographical route generation
1. **Objective:** a dependable, concurrency-safe route service with explicit constraints, multiple validated alternatives and repeatable results.
2. **Features:** port catalogue; snapping with distance and failure state; ≤ 3 distinct candidates; exclusion polygon/circle with buffer and validity; mandatory waypoints; segment-level validation gate; reroute with comparison; route metadata and versions; display simplification that does not alter validated geometry.
3. **Backend:** `constraints.py`, `engine.py`, `/api/v1/{ports,routes,constraints}`, error model, DB models (zones, zone events, route sets), Alembic.
4. **Frontend:** candidate comparison (≤ 3 colours), zone drawing (polygon, circle), zone list (activate/deactivate/delete), waypoint picking, validation and explanation panels, reroute action. Real API only.
5. **DB:** `exclusion_zones`, `constraint_events`, `route_sets`.
6. **External APIs:** none new.
7. **ML:** none (Roadmap Stage 0).
8. **Dependencies:** audit (done) → engine refactor → constraints → candidates → API → UI → QA.
9. **Ownership:** A1 engine and validation; A2 API/DB; A5 UI; A6 QA; A0 integration.
10. **Deliverables:** stable routing API, port lookup, comparison map, zone editor, waypoint editor, validation report, version metadata, regression fixtures (synthetic + real-data passages).
11. **Acceptance (Roadmap p.6–7):** no feasible route without passing validation; structured no-route; waypoints in order within tolerance; zones respected after reroute, incl. buffer and dates; reproducible; latency, failure reason and validation summary exposed.
12. **Completion condition:** all P1 tasks DONE; synthetic suite green; real-data suite green (or failures documented as data-limitation findings); QA sign-off recorded in `IMPLEMENTATION_STATUS.md`.

### Phase 2 — Environmental intelligence
1. **Objective:** time-dependent weather, wave and current context for every candidate, with provenance and freshness.
2. **Features:** provider adapters (weather/waves, currents) behind one interface; route sampling with estimated passage times; normalization (units, timestamps, conventions); gap/stale marking (no zero-filling); exposure summaries; forecast-time-aware overlays; snapshot references for reproducibility.
3. **Backend:** `app/environment/{providers/,sampler.py,models.py}`; `POST /api/v1/routes/{id}/evaluate` (or inline in candidates with `departure_time` + `speed_kn`); job for forecast caching.
4. **Frontend:** per-segment condition chart along route; overlay toggle with valid time; freshness badges.
5. **DB:** `environmental_snapshots` (provider, product, issue_time, valid_time, retrieved_at, units, quality, payload reference).
6. **External APIs:** start with **Open-Meteo Marine + Forecast** (no key; non-commercial free tier, documented). Then NOAA GFS-Wave / ECMWF open data (CC-BY-4.0) as the commercial-safe path; Copernicus Marine currents with account credentials (config only until supplied).
7. **ML:** none.
8. **Dependencies:** P1 routes + timestamps (needs a provisional speed) → sampler → adapters.
9. **Ownership:** A3 adapters and sampler; A2 API/persistence; A5 UI; A6 QA.
10. **Deliverables:** adapter interface + ≥ 1 working provider; sampler; freshness metadata; UI conditions view.
11. **Acceptance (Roadmap p.8):** every value has source, product, issue/valid/retrieval time, units and quality; gaps visible, never zero-filled; evaluation uses segment arrival times; overlays show forecast time; past recommendation reproducible from stored snapshot (where licensing allows).
12. **Completion:** acceptance met on ≥ 3 real routes; provider failure modes tested (timeout, malformed, stale).

### Phase 3 — Vessel intelligence, ETA and fuel
1. **Objective:** vessel-aware feasibility and transparent ETA/fuel estimates with uncertainty.
2. **Features:** vessel registry (identity, dimensions, performance, operational state, fuel); dimension gates on passages (with explicit data-authority flags); baseline ETA (distance/speed + currents from P2 + port-waiting assumption); baseline fuel (vessel curve or cube law, explicitly labelled); cost and emissions with timestamped assumptions; sensitivity to speed and departure; user overrides.
3. **Backend:** `app/vessels/`, `app/predictions/{eta.py,fuel.py}`; `/api/v1/vessels` CRUD; estimates attached to candidates.
4. **Frontend:** vessel selector/editor; ETA/fuel/cost/CO₂ ranges per alternative; assumption override panel.
5. **DB:** `vessels`, `vessel_states`, `predictions` (method/model version, inputs hash, uncertainty).
6. **External APIs:** none required (operator-supplied particulars); fuel price input is user-provided.
7. **ML:** Stage 1 data collection schema only. ML experiments (CatBoost/LightGBM) **only after labelled voyages exist**, evaluated with voyage/vessel/time hold-outs vs the baseline.
8. **Dependencies:** P1 + P2 (currents for SOG) → vessel profiles → baselines → (data) → ML.
9. **Ownership:** A4 predictions; A2 vessel API/DB; A5 UI; A6 QA.
10. **Deliverables:** vessel API + UI, baseline ETA/fuel services with method versions and intervals, data-collection schema.
11. **Acceptance (Roadmap p.9):** every estimate shows method/version, coverage and assumptions; uncertainty visible; overrides recalculate; any model is evaluated on held-out voyages by vessel class.
12. **Completion:** baselines live; ML explicitly deferred or evaluated with documented data.

### Phase 4 — Risk intelligence and advanced rerouting
1. **Objective:** evidence-based, multi-dimensional risk with controlled, human-approved rerouting.
2. **Features:** official warning ingestion (source, issue/expiry, geometry); weather hazard overlays (cyclone advisories); security advisories (source + assessment date); port/waterway status; separate risk dimensions; automatic expiry with history; re-evaluation triggers; what-if simulation; approval workflow (acknowledge → approve, original and replacement retained).
3. **Backend:** `app/risk/`, warnings ingestion jobs, `/api/v1/voyages/{id}/reroute`, `/approvals`.
4. **Frontend:** risk layers with source and validity; alert inbox; approval UI; what-if panel.
5. **DB:** `voyages`, `route_versions` (immutable), `risk_items`, `approvals`, `audit_events`.
6. **External APIs:** NGA MSI / NAVAREA broadcast warnings, NHC/JTWC advisories (terms to verify).
7. **ML:** none (no risk ML without labelled, bias-aware data).
8. **Dependencies:** P1 constraints + reroute; P2 weather; persistence of voyages/route versions.
9. **Ownership:** A3 ingestion; A1 constraint application; A2 workflow/API; A5 UI; A6 QA.
10. **Deliverables:** warnings pipeline, risk dimensions, approval workflow, what-if.
11. **Acceptance (Roadmap p.10):** each risk item has source, issue time, validity, geography, category, confidence and status; expired items deactivate but are retained; no auto-reroute bypasses hard constraints or approval; official vs advisory vs preference distinguishable; rejection/recommendation explained.
12. **Completion:** above met with ≥ 1 real warning source.

### Phase 5 — Voyage monitoring and AIS
1. **Objective:** compare the approved plan with observed progress; detect deviations; update ETA.
2. **Features:** AIS ingestion adapter; time-ordered, deduplicated, quality-checked track; cross-track deviation; stop/low-speed/gap detection; ETA updates with range; idempotent alerts with acknowledge/assign/comment/close; event timeline; plan-version-aware analytics.
3. **Backend:** `app/monitoring/{ais/,deviation.py,alerts.py}`; background stream/poll worker.
4. **Frontend:** monitoring view (track vs plan, alerts, timeline).
5. **DB:** `ais_observations` (partitioned/retention), `alerts`, `alert_events`.
6. **External APIs:** aisstream.io (free beta, key required, no SLA) or a commercial vendor; credentials via env only.
7. **ML:** rules + robust statistics first; ML anomaly scoring later as a secondary signal.
8. **Dependencies:** P4 voyages/approved route versions; provider credentials.
9. **Ownership:** A3 AIS adapter; A2 alerts/workers; A4 anomaly rules; A5 UI; A6 QA.
10. **Deliverables:** monitoring pipeline + UI.
11. **Acceptance (Roadmap p.11):** ordered, deduplicated, quality-checked tracks; idempotent alerts; audit trail; explicit outage handling; plan version retained per time.
12. **Completion:** demonstrated on a live or recorded AIS feed.

### Phase 6 — Commercial platform, fleet operations and analytics
1. **Objective:** multi-user, multi-vessel operations with governance.
2. **Features:** fleet dashboard; organizations, roles (planner, reviewer, admin, read-only), MFA option; templates, saved routes, comments; historical analytics (planned vs actual distance, ETA, fuel, deviation); port intelligence (licensed data); diversion analysis; emissions reporting; API/webhooks; exportable voyage pack; metering, tenancy, support tooling.
3. **Backend:** auth (OIDC/JWT), tenancy scoping, analytics queries, export, webhooks.
4. **Frontend:** dashboard, admin/data-health, analytics.
5. **DB:** `organizations`, `users`, `memberships`, tenancy columns; PostgreSQL (+PostGIS if spatial queries justify it).
6. **External APIs:** identity provider; integration targets per customer.
7. **ML:** learning-to-rank only on real operator feedback (late).
8. **Dependencies:** all prior phases.
9. **Ownership:** A2 platform; A5 UI; A6 security review; A0 governance.
10. **Deliverables:** production deployment (containers, CI/CD, backups, monitoring, runbooks).
11. **Acceptance (Roadmap p.11–12):** identity, auditability, reliability, data governance, security and operations minimums met; pilot with maritime professionals.
12. **Completion:** pilot acceptance recorded.

---

## D. Dependency graph

```mermaid
flowchart LR
    AUD[Audit] --> SAFE[Concurrency-safe engine + validation gate]
    SAFE --> CONS[Exclusion zones]
    SAFE --> WP[Mandatory waypoints]
    SAFE --> ALT[Alternatives]
    CONS --> REROUTE[Reroute + comparison]
    WP --> REROUTE
    ALT --> API1[/api/v1 routing/]
    CONS --> DB1[(Zones + audit)]
    API1 --> UI1[Phase-1 UI]
    REROUTE --> UI1
    UI1 --> QA1[QA sign-off P1]
    QA1 --> SAMP[Route time sampling]
    SAMP --> ENVAD[Weather/current adapters] --> EVAL[Weather-aware evaluation]
    EVAL --> VES[Vessel profiles] --> BASE[ETA/fuel baselines]
    BASE --> DATA[Voyage outcome data collection] --> ML[ML experiments]
    CONS --> WARN[Official warnings ingestion] --> RISK[Risk dimensions + approval]
    RISK --> VOY[Voyages + route versions]
    VOY --> AIS[AIS ingestion] --> MONI[Deviation + alerts]
    MONI --> FLEET[Fleet dashboard + analytics]
    RISK --> AUTH[Auth/roles] --> FLEET
```

Key rules: validation before optimization; exclusion zones before dynamic rerouting; weather ingestion before weather-aware prediction; vessel profiles before vessel-specific fuel; historical voyage data before supervised ML; AIS before live monitoring; auth before multi-tenant features.

## E. Implementation sequence (practical order)
1. Engine safety: per-request graph copy, validation gate, honest snapping, error codes (P1-GEO-1..3).
2. Vectorized water tests + exact segment check + antimeridian edges + graph manifest (P1-GEO-4..6).
3. Constraint engine and integration in search, refinement, smoothing and validation (P1-GEO-7..8).
4. Waypoints, alternatives, reroute (P1-GEO-9..11).
5. `/api/v1` + DB + Alembic + ports catalogue (P1-API-*).
6. Frontend integration (P1-FE-*), started in parallel once the API schemas are frozen.
7. Real-data regression run + QA review (P1-QA-*).
8. Phase 2 adapter interface + Open-Meteo adapter + sampler (P2-*), then phases 3–6 in order.

## F. Technical decisions (ADR log)
| ID | Area | Decision | Reason |
|---|---|---|---|
| ADR-01 | Backend | Keep FastAPI modular monolith; add `/api/v1` routers; keep legacy endpoints | Roadmap §12; existing UI compatibility; no microservices needed |
| ADR-02 | Concurrency | Per-request **copy** of the global graph (`nx.Graph.copy()`) to attach query ports and remove constrained edges | Fixes shared-mutation race; ~3k nodes, so a copy is cheap; also the natural place to apply constraints |
| ADR-03 | Validation | Final gate = geodesic densification + **exact** coverage test (`union_all(candidate water polygons).covers(segment)`) + zone intersection; sampled checks remain for graph construction speed | Roadmap "segment-level, not vertices"; split polygons need a union for exact coverage |
| ADR-04 | Constraints | Zones are hard constraints: removed graph nodes/edges, refinement nodes/edges filtered, smoothing checked, final validation checked. Circles become geodesic polygons; buffers use a local azimuthal-equidistant projection. | Roadmap: "do not rely on a visual overlay alone" |
| ADR-05 | Alternatives | Candidate pool from (a) shortest path, (b) passage-avoidance (block each traversed chokepoint corridor), (c) edge-penalty iterations; diversity filter on shared coarse-edge length; ≤ 3 returned, fewer if not distinct | Roadmap §10 "avoid three-shortest-paths pattern" |
| ADR-06 | Persistence | SQLAlchemy 2 + Alembic; **SQLite by default** (`data/voyageiq.db`), `VOYAGEIQ_DATABASE_URL` for PostgreSQL; geometry stored as GeoJSON | Zero-infrastructure dev; Postgres-compatible schema; PostGIS deferred until spatial queries need it (Roadmap §11) |
| ADR-07 | Graph cache | Keep pickle (trusted internal artefact) + **manifest** (dataset fingerprint, params, passages hash, algorithm version); rebuild on mismatch | Prevents stale caches; minimal change; migration to npz/Parquet deferred |
| ADR-08 | Antimeridian | Add dateline-wrapping edges in the global graph; refine each side of a dateline crossing separately | Fixes Pacific discontinuity without rewriting the refiner |
| ADR-09 | Frontend | Keep React + Leaflet in Phase 1; custom draw tools (no new map dependency) | Preserve stack; avoid unnecessary packages; re-evaluate MapLibre/deck.gl for Phase-2 overlays |
| ADR-10 | Weather (P2) | Provider-adapter interface; first adapter Open-Meteo (keyless, non-commercial terms flagged); commercial path NOAA/ECMWF open data | Roadmap §5; licensing honesty |
| ADR-11 | AIS (P5) | Adapter + config; aisstream.io as dev candidate; no data without credentials | Roadmap §8; no fake integrations |
| ADR-12 | ML | Baselines first; no model without labelled data; separate prediction services | Roadmap §3 |
| ADR-13 | Background jobs | FastAPI `BackgroundTasks`/in-process scheduler for P2; dedicated worker (RQ/Arq + Redis) only when P5 streaming needs it | Avoid premature infrastructure |
| ADR-14 | Observability | Structured logging with request IDs and stage timings in responses; metrics endpoint later | Roadmap §14 |
| ADR-15 | Deployment | Dockerfile + compose (api, frontend build, optional postgres) in Phase 6; dev = uvicorn + vite | Stage-appropriate |

## G. Progress tracking

Status values: TODO / IN_PROGRESS / BLOCKED / REVIEW / DONE. P = priority (P0 highest).

### Phase 1
| ID | Description | Pri | Owner | Deps | Status | Acceptance |
|---|---|---|---|---|---|---|
| P1-AUD-1 | Repository audit + git remote verification | P0 | A0 | — | DONE | `CODEBASE_AUDIT.md` |
| P1-ENV-1 | Local env: venv (py3.12), dataset download, graph build | P0 | A0 | — | IN_PROGRESS | Engine starts locally; counts recorded |
| P1-GEO-1 | Per-request graph copy; remove shared mutation | P0 | A1 | AUD | DONE | Concurrent requests don't interfere (test) |
| P1-GEO-2 | Validation **gate**: invalid → fallback to validated coarse path, else NO_FEASIBLE_ROUTE | P0 | A1 | GEO-1 | DONE | No `route_found:true` with invalid segments |
| P1-GEO-3 | Honest snapping: no unchecked boundary fallback; snap distance reported | P0 | A1 | — | DONE | Snap result includes distance_km; failure explicit |
| P1-GEO-4 | Vectorized point-in-water and edge sampling (same semantics) | P1 | A1 | — | DONE | Same results on fixtures; faster |
| P1-GEO-5 | Exact segment coverage check in final validation | P0 | A1 | GEO-4 | DONE | Thin-land fixture caught that sampling misses |
| P1-GEO-6 | Antimeridian edges + corridor-edge validation + graph manifest | P1 | A1 | GEO-4 | REVIEW | Trans-Pacific route found; stale cache rebuilt |
| P1-GEO-7 | Constraint engine: polygon/circle zones, buffer, validity window | P0 | A1 | — | DONE | Unit tests on geometry and time windows |
| P1-GEO-8 | Apply constraints in graph, refinement, smoothing, validation | P0 | A1 | GEO-1,7 | DONE | Zero zone violations; blocked-only path → no-route |
| P1-GEO-9 | Mandatory waypoints (ordered legs, tolerance) | P0 | A1 | GEO-8 | DONE | Visits in order; tolerance reported |
| P1-GEO-10 | Alternatives (pool + diversity, ≤ 3, honest fewer) | P0 | A1 | GEO-8 | DONE | Distinct routes with labels and explanations |
| P1-GEO-11 | Reroute + route-change comparison | P1 | A1 | GEO-8,10 | DONE | Added distance, affected zones, reasons |
| P1-GEO-12 | Chokepoint traversal by node attributes (not bbox) | P2 | A1 | GEO-1 | DONE | No Gibraltar false positive in the western Med |
| P1-API-1 | `/api/v1` routers, error model, request IDs, versions in responses | P0 | A2 | GEO-* | DONE | OpenAPI documented; codes stable |
| P1-API-2 | SQLAlchemy models + Alembic: zones, constraint_events, route_sets | P0 | A2 | — | DONE | `alembic upgrade head` works on SQLite |
| P1-API-3 | Zone CRUD + audit events | P0 | A2 | API-2,GEO-7 | DONE | Create/list/update/deactivate/delete with events |
| P1-API-4 | Port catalogue JSON with provenance + `/api/v1/ports` | P1 | A2 | — | DONE | Search by name/country |
| P1-API-5 | Real `/health` readiness; tighten CORS; no exception text leak | P1 | A2 | — | DONE | Unhealthy when data/graph missing |
| P1-FE-1 | API client + types for v1 | P0 | A5 | API-1 | IN_PROGRESS | Typed, real calls |
| P1-FE-2 | Candidate comparison (≤ 3 routes, select, explanations, validation) | P0 | A5 | FE-1 | IN_PROGRESS | Works against the real backend |
| P1-FE-3 | Exclusion zone drawing (polygon, circle) + list/toggle/delete | P0 | A5 | FE-1,API-3 | IN_PROGRESS | Zones persist and affect routing |
| P1-FE-4 | Mandatory waypoint picking + ordering | P1 | A5 | FE-1 | IN_PROGRESS | Waypoints in request; shown on map |
| P1-FE-5 | Reroute action + change comparison | P2 | A5 | FE-2 | IN_PROGRESS | Shows delta vs previous |
| P1-QA-1 | Synthetic-geometry test suite (land, zones, no-route, waypoints, continuity) | P0 | A6 | GEO-* | DONE | < 30 s, green |
| P1-QA-2 | Real-data regression (existing 17 tests + new passages) | P0 | A6 | ENV-1 | BLOCKED | Green or documented data findings |
| P1-QA-3 | Independent review of the Phase-1 implementation | P0 | A6 | all | TODO | Findings resolved or logged |

### Phases 2–6 (task seeds; expand when the phase starts)
| ID | Description | Phase | Pri | Owner | Deps | Status |
|---|---|---|---|---|---|---|
| P2-ENV-1 | Provider adapter interface + data model (provenance fields) | 2 | P0 | A3 | P1 done | DONE |
| P2-ENV-2 | Open-Meteo marine/forecast adapter (timeouts, retries, quality flags) | 2 | P0 | A3 | ENV-1 | DONE |
| P2-ENV-3 | Route time sampling (segment arrival times from speed) | 2 | P0 | A1/A3 | P1 | DONE |
| P2-ENV-4 | Exposure summaries + gaps; API exposure | 2 | P1 | A3/A2 | ENV-2,3 | DONE |
| P2-ENV-5 | Snapshot persistence for reproducibility | 2 | P1 | A2 | ENV-2 | TODO |
| P2-ENV-6 | NOAA/ECMWF commercial-safe adapter evaluation | 2 | P2 | A3 | ENV-1 | TODO |
| P2-FE-1 | Conditions along route + freshness badges | 2 | P1 | A5 | ENV-4 | TODO |
| P3-VES-1 | Vessel registry API + UI | 3 | P0 | A2/A5 | P2 | IN_PROGRESS |
| P3-PRED-1 | Baseline ETA (STW + currents → SOG) with interval | 3 | P0 | A4 | VES-1,P2 | DONE |
| P3-PRED-2 | Baseline fuel/CO₂/cost with method versions | 3 | P0 | A4 | VES-1 | REVIEW |
| P3-GATE-1 | Vessel dimension gates on passages (authority-flagged) | 3 | P1 | A1 | VES-1 | TODO |
| P3-DATA-1 | Voyage outcome data-collection schema | 3 | P1 | A4/A2 | VES-1 | TODO |
| P4-RISK-1 | Official warning ingestion (source evaluation first) | 4 | P0 | A3 | P1 | TODO |
| P4-RISK-2 | Risk dimensions model + overlays | 4 | P0 | A3/A5 | RISK-1 | TODO |
| P4-APP-1 | Voyages, immutable route versions, approvals, audit | 4 | P0 | A2 | P1 | TODO |
| P4-WHATIF-1 | What-if simulation | 4 | P2 | A1/A5 | APP-1 | TODO |
| P5-AIS-1 | AIS adapter (aisstream.io), credentials via env | 5 | P0 | A3 | P4 | TODO |
| P5-MON-1 | Track QA, deviation, gaps, ETA updates, idempotent alerts | 5 | P0 | A2/A4 | AIS-1 | TODO |
| P6-AUTH-1 | AuthN/Z, organizations, roles | 6 | P0 | A2 | P4 | TODO |
| P6-FLEET-1 | Fleet dashboard + analytics | 6 | P1 | A5/A2 | P5 | TODO |
| P6-OPS-1 | Docker/CI/backups/runbooks | 6 | P1 | A2 | — | TODO |
| P6-LEG-1 | Licence review (tiles, data providers, ODbL) | 6 | P1 | A0 | — | TODO |


### Status notes (2026-12-11)
- **P1-GEO-6 REVIEW:** antimeridian edges and the manifest are verified on synthetic geometry. A real-data graph rebuild is pending the dataset download.
- **P1-QA-2 BLOCKED:** waiting on the ~910 MB OSM dataset download (in progress).
- **P2-ENV-2:** the Open-Meteo adapter ships **disabled by default** because the free tier is non-commercial only (see `docs/providers.md`).
- **P3-PRED-2 REVIEW:** fuel is a cube law from the vessel's own reference point, and it abstains without one. No cost model yet (fuel prices need a source). No fuel interval until calibrated.
- **P3-VES-1:** the API is done. The UI is not yet built.
- See `IMPLEMENTATION_STATUS.md` for evidence.
