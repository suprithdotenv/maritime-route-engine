# VoyageIQ Phase 1: independent QA review (A6)

_Date: 2026-12-11. Reviewer: A6 (QA, Integration and Reliability). Branch: `feature/phase1-routing-foundation` (working tree as of 20:55 local time; `engine.py` and `router.py` changed during the review, and every test was re-run against the final state)._

## Scope and method

- I verified everything independently on synthetic geometry. The OSM dataset is not available yet: `data/` holds only a partly downloaded zip.
- The new suite is `tests/qa/`. It has 96 tests: 75 pass and 21 are `xfail(strict=True)`. Each xfail documents a confirmed bug and names its QA id, so the suite turns red as soon as a bug is fixed and its marker must be removed.
- Land and zone safety is checked with an **independent oracle** (`tests/qa/_helpers.py`). The oracle samples each returned segment every 0.5 km along its WGS84 geodesic with pyproj and tests those points against the raw shapely water and zone geometries. It shares no code with `SpatialIndex`, `RouteValidator` or `ConstraintSet`.
- `tests/conftest.py` skips everything outside `tests/unit/` when the dataset is missing. `tests/qa/conftest.py` lifts that skip for `tests/qa/` only, because the QA suite needs no dataset.
- Results:

  | Run | Result |
  |---|---|
  | `.venv/bin/python -m pytest tests/qa -q` | `75 passed, 21 xfailed` in about 35–40 s |
  | `.venv/bin/python -m pytest tests/unit -q` | `33 passed` in about 12 s |
  | `pytest tests -q` | `108 passed, 19 skipped, 21 xfailed`. The 19 skips are the real-data tests, which wait for the dataset. |

**Headline:** I found no way to get a route that crosses land, or that enters a correctly formed zone, returned as `status=ok`. The final validation gate held against every attack I tried: thin strips, seams, pinch points, refiners that take bad shortcuts or emit NaN, and an exact-dateline case. The serious problems are elsewhere:
- **QA-001:** some zones are built with the wrong geometry.
- **QA-002:** the returned geometry is only safe if it is read as geodesics.
- **QA-003:** availability. The engine reports false "no route" results near thin land.
- **QA-004:** a secret leaks into the logs.

## Findings, ranked by severity

### Critical

**QA-001: a buffered zone near the antimeridian or a pole becomes an invalid polygon that blocks the wrong area**
- Location: `app/routing/constraints.py:65-75` (`buffer_km`), applied at `:122-123`.
- Reproduction:
  1. Call `build_zone_geometry("polygon", coordinates=[(179,0),(179.9,0),(179.9,1),(179,1)], buffer_distance_km=50)`.
  2. The result is an invalid polygon with bounds of about −179.97…179.99, which spans the whole globe.
  3. Wrap it in a `ConstraintSet`. `point_violations(0, 0.5)` returns the zone, so the Gulf of Guinea is blocked. `point_violations(179.5, 0.5)` returns `[]`, so the area the user drew is **not** blocked.
  4. A circle with centre (179, 0), radius 50 km and a 100 km buffer fails the same way.
  5. A polygon at lat 88.5–88.9 with a 200 km buffer does not cover (5°, 89.5°), which is 67 km away.
  6. The same thing happens through `POST /api/v1/constraints/exclusion-zones`: the zone is accepted with status 201.
- Expected: either `UNSUPPORTED_GEOMETRY`, which the antimeridian/pole guards already give for plain circles and polygons, or a correct, valid geometry.
- Actual: the zone is accepted silently and enforced in the wrong place. A route can pass through the area the user excluded.
- Test: `tests/qa/test_qa_zones.py::test_buffered_zone_near_antimeridian_or_pole` (3 cases).
- Fix:
  1. After buffering, re-run the antimeridian and pole checks on the result.
  2. Reject the zone if `not geom.is_valid`, or if the buffered longitude span is more than 180°.
  3. Better: unwrap longitudes before projecting, and split the result at ±180° into a MultiPolygon.

### High

**QA-002: returned geometry is valid only when read as geodesics; read as straight lines it can cross land or zones**
- Locations:
  - `app/routing/engine.py:48,160`: direct line-of-sight legs up to 400 km.
  - `app/routing/regional_refinement.py:193`: smoothing shortcuts up to 600 km.
  - `app/routing/route_validation.py`: validates the geodesic.
- Reproduction:
  1. Use water `box(-30,30,30,75)` with an island `box(-0.5,59.95,0.5,60.01)`.
  2. Route from (−3, 60) to (3, 60). The engine returns the 2-point route `[[-3,60],[3,60]]` with `is_valid=true`. The geodesic bulges north to 60.034°, so it clears the island.
  3. The same vertices drawn as a GeoJSON LineString (RFC 7946 says these are straight lines in lon/lat), as a Leaflet polyline, or as rhumb-line legs exported to an ECDIS cross the island.
  4. A zone in the same place gives the same result.
  5. The bulge is about L²·tanφ/8R: about 4 km for 333 km at 60°N and about 12 km for 600 km.
- Expected: the roadmap requires that "display simplification … does not alter validated geometry". Every way a consumer can reasonably read the returned coordinates should be safe.
- Actual: only the geodesic reading is safe.
- Test: `tests/qa/test_qa_land_safety.py::test_returned_geometry_safe_under_planar_interpretation` (land and zone cases).
- Fix:
  1. Densify returned coordinates, for example to ≤ 25 km or ≤ 0.1 km cross-track error between the geodesic and the rhumb line.
  2. Alternatively, also validate each segment as a rhumb/planar line and reject it if either reading fails.
  3. Document the leg interpretation in the API contract, for example `leg_type: "geodesic"`.

**QA-003: false `no_feasible_route` near thin land; the engine never looks for a detour after the exact gate rejects a leg**
- Locations:
  - `app/routing/engine.py:160` (direct line of sight, sampled every 15 km), `:236-256` (`_finalize`) and `:380`.
  - Sampled checks in `app/routing/local_routing.py:72,84`, `app/routing/global_graph.py:195` and `app/routing/regional_refinement.py:121,193`.
- Reproduction:
  1. Use open sea `box(-30,-30,30,30)` with a strip 2 km wide and 2° or 12° long. For example (−1,0)→(1,0) uses strip `box(0,-1,0.02,1)`, and (−20,0.3)→(20,0.3) uses `box(0,-6,0.02,6)`.
  2. Every candidate is rejected with `VALIDATION_FAILED`, although a trivial detour exists.
  3. In the "gauntlet" world, 4 of 6 easily routable O/D pairs fail the same way.
- Why it happens: the sampled checks accept edges that step over the strip. Then the exact gate correctly rejects both the refined and the coarse geometry, and the engine never re-searches without the offending edge.
- Impact: safety holds, but this is a primary function. Real coastlines with barrier islands, spits and breakwaters will hit it, so the real-data suite needs to measure how often.
- Tests:
  - `test_qa_land_safety.py::test_thin_strip_in_open_sea_is_routable` (xfail).
  - `test_gauntlet_never_returns_land_crossing`, which passes because every failure is structured.
- Fix:
  1. When a leg fails the exact gate, remove or penalise the failing coarse edges (or connectors) and run A* again, for a small bounded number of retries.
  2. Run `segment_in_water_exact` for direct line-of-sight, connector and smoothing decisions; they are few per request.
  3. Optionally mark graph edges as `exact_valid` at build time.

**QA-004: the Open-Meteo API key is written to the logs**
- Locations: `app/environment/providers/open_meteo.py:120-121` (key sent as the `?apikey=` query parameter) and `app/main.py:25-28` (root logging at INFO).
- Reproduction: run commercial mode with any response. httpx logs `INFO httpx: HTTP Request: GET https://customer-marine-api.open-meteo.com/v1/marine?...&apikey=<KEY> "HTTP/1.1 403 Forbidden"`. This violates the module's own docstring ("never logged").
- Test: `test_qa_predictions_security.py::test_api_key_never_logged` (xfail).
- Results, errors and `status()` do not contain the key: `test_api_key_not_in_results_status_or_errors` passes.
- Fix:
  1. Set `logging.getLogger("httpx").setLevel(logging.WARNING)`, and the same for `httpcore`, in `main.py`.
  2. Add a logging filter that redacts `apikey=`.
  3. Send the key in a header if Open-Meteo supports one. Otherwise keep the query parameter and rely on the redaction.

### Medium

**QA-005: malformed coordinates, NaN, or deleting a referenced vessel cause unhandled 500s**
- Locations:
  - `app/api/v1/schemas.py:146`: `previous_route` has no pair or range validator.
  - `app/routing/engine.py:75,507` (`remaining_route` and `tuple(p)`).
  - `app/api/v1/voyages.py:33,65-84`: `RouteRef.coordinates` is unvalidated, and a NaN reaches the `NOT NULL route_versions.distance_km` column.
  - `app/api/v1/vessels.py:112`: `EvaluateRequest.coordinates`.
  - `app/api/v1/vessels.py:103-105`: `DELETE` raises a foreign-key `IntegrityError`.
- Reproduction: each of these returns 500 `INTERNAL_ERROR`:
  - `previous_route: [[1],[2,2]]`
  - a voyage with `coordinates: [[1],[2,2]]` or `[[NaN,0],[1,1]]`
  - `/routes/evaluate` with the same values
  - `DELETE /vessels/{id}` while a voyage references the vessel
- Expected: 422 `VALIDATION_ERROR`, or 409 `CONFLICT` for the vessel. The envelope and no-leak handling are correct.
- Test: `test_qa_api_contract.py::test_bad_input_is_4xx_not_500` (6 cases).
- Fix:
  1. Define one shared `Coordinates` type, for example a `conlist` of 2 finite floats in WGS84 range, and use it in every request model.
  2. Map `IntegrityError` to 409.

**QA-006: voyage `departure_time` loses its UTC offset on SQLite**
- Location: `app/api/v1/voyages.py:131`, which stores `body.departure_time` without `_utc()`.
- Reproduction: create a voyage with `departure_time: "2027-01-01T10:00:00+05:00"`. `GET` returns `"2027-01-01T10:00:00"`: naive, and 5 h wrong if read as UTC.
- `created_at` and `updated_at` also come back naive from `GET`/list, but aware (`+00:00`) from create.
- Test: `test_qa_db_workflow.py::test_voyage_departure_time_round_trips_as_same_instant` (xfail).
- Fix:
  1. Normalise to UTC on write, as `ZoneService` already does.
  2. Re-attach UTC on read, with a `TypeDecorator` for all `DateTime(timezone=True)` columns.

**QA-007: endpoints that skip the readiness check load data inside the request**
- Locations:
  - `app/api/routes.py:68-93`: legacy `/route` and `/route/debug`.
  - `app/api/v1/voyages.py:70`: create, route-versions, submit and approve all call `engine.validate`.
  - `app/geo/spatial_index.py:57`: `initialize()` has no lock.
- Reproduction: with an engine that is not initialised, `POST /route` returns 200 and `POST /api/v1/voyages` returns 201. Both built the index and graph synchronously.
- Impact:
  - With the real dataset, this is a load of several minutes and about 1 GB on a request thread, and can run more than once at the same time.
  - With the dataset missing, legacy `/route` returns 500.
- Test: `test_qa_api_contract.py::test_endpoints_refuse_while_engine_not_ready` (2 cases).
- Fix: call `ensure_ready()` in both places, and add a lock to `SpatialIndex.initialize`.

**QA-008: approval checks zones effective "now", not over the voyage window**
- Location: `app/api/v1/voyages.py:70-71`, which uses `ConstraintSelection()` (`evaluate_at = now`).
- Reproduction:
  1. Create a voyage departing 2031-01-01 that goes through the canal.
  2. Create a zone valid from 2031-01-01T06:00Z.
  3. Submit, then approve. The approval succeeds.
- Expected: the acceptance criterion "zones respected … incl. dates" suggests that zones effective during the planned passage should block approval. At minimum, approval should warn.
- Test: `test_qa_db_workflow.py::test_approval_considers_zones_effective_during_the_voyage` (xfail).
- Fix:
  1. Validate against every zone whose window overlaps [departure, departure + estimated duration]. That needs a speed, or a conservative open-ended window.
  2. Store the evaluation window in the event details.

**QA-009: throughput drops under concurrent requests**
- Location: the threadpool design. Sync endpoints run in FastAPI's threadpool (40 threads).
- Measurement: canal world, 3 candidates per request, run in-process with threads:

  | Threads | Wall time | Per request |
  |---|---|---|
  | 1 | 0.22 s | 0.22 s |
  | 2 | 1.04 s | 0.52 s |
  | 4 | 3.09 s | 0.77 s |
  | 8 | 7.15 s | 0.89 s |
  | 8 requests run one after another | 2.48 s | 0.31 s |

- Result: concurrent execution is about 3× slower overall than running the requests one by one. The cause is GIL convoying on many short GEOS calls. The results stay correct: `test_concurrent_requests_match_serial_and_leave_graph_intact` passes.
- Fix:
  1. Bound routing concurrency per worker, for example with a `threading.Semaphore(1–2)` around `generate_candidates`.
  2. Scale with processes (`uvicorn --workers N`) or a job queue.
  3. Re-measure on real data.

### Low

| ID | Finding | Location | Fix |
|---|---|---|---|
| QA-010 | Rate limiter: keyed on `request.client.host`, so all users share one bucket behind a proxy; it is per-process; its dict of IPs is never pruned. | `app/api/v1/router.py:48-68` | Use trusted `X-Forwarded-For` handling, prune empty deques, and move to a shared store with multiple workers. |
| QA-011 | No request-body size limit: a 20 MB JSON body is read and parsed (200). Lists are capped, but a single string field is not. | `app/main.py` | Set FastAPI `max_body_size` (for example 5 MB) or a reverse-proxy limit. Test `test_oversized_body_rejected` (xfail). |
| QA-012 | 500 responses lack the `X-Request-ID` header (the body has it). `request_context` never gets a response when `call_next` raises. | `app/main.py:77-86` | Use a pure ASGI middleware, or set the header in the `Exception` handler. Test `test_500_response_carries_request_id_header` (xfail). |
| QA-013 | ETA does not abstain when the vessel cannot make headway: SOG is floored at 1 km/h, which gives a huge but "valid" ETA. The low/high values are labelled honestly as a sensitivity range. | `app/predictions/baselines.py:82-86` | Abstain, or flag `quality="no_headway"`, when STW + current ≤ about 1 kn. Test `test_eta_abstains_when_vessel_cannot_make_headway` (xfail). |
| QA-014 | Graph cache: `pickle.load` trusts any file whose JSON manifest matches, and the manifest has no hash of the pickle. This is accepted risk per ADR-07 / planning B. | `app/routing/global_graph.py:110-116` | Store a SHA-256 of the pickle in the manifest and verify it before loading. Keep `data/cache` non-writable by the service user. |
| QA-015 | `X-Request-ID` is only truncated (64 characters), not sanitised. It is logged verbatim (`request_id=%s …`), so a client can forge `key=value` log fields. CR/LF cannot arrive through HTTP/1.1 parsers. | `app/main.py:79` | Restrict it to `[A-Za-z0-9._-]{1,64}` and otherwise generate a new one. |
| QA-016 | Legacy `/route` returns `str(e)` for any `ValueError` raised anywhere in the engine stack, which can leak internal text. Today only the coordinate check raises one. | `app/api/routes.py:82-86,109-113` | Catch a dedicated exception type. |
| QA-017 | An antimeridian crossing is represented as a segment with \|Δlon\| > 180 (for example `[177, 3.5] → [-180, 3.5]`), and lattice nodes sit exactly on −180. This is correct, but consumers must unwrap it or the map draws a line across the world. | `app/routing/global_graph.py:155`, the engine output | Document it in the contract, or return a MultiLineString split at ±180 for display. |

### Info (works as designed; recorded)

- A zone boundary counts as inside (`intersects`). Routes never touch a zone edge, which is conservative. Tests: `test_point_on_zone_boundary_counts_as_inside` and `test_zone_touching_route_line_is_never_entered`.
- Water polygons that touch at a single vertex (a pinch point) are not treated as passable. Test: `test_pinch_point_between_touching_water_polygons_is_not_water`.
- CORS:
  - only configured origins are allowed;
  - `allow_credentials=False`;
  - a pre-flight request from a disallowed origin gets 400;
  - `*` is not configured.

## Phase 1 acceptance criteria → evidence

Criteria come from `planning.md` §C Phase 1 item 11 (acceptance), item 2 (features), FR-1..8 and the non-functional requirements. All test names are under `tests/qa/` unless marked `unit/`.

| Criterion | Evidence | Status |
|---|---|---|
| No feasible route is returned without passing validation (land) | `test_gauntlet_never_returns_land_crossing` (6 O/D), `test_random_od_pairs_with_random_zones_never_violate`, `test_bad_refinement_falls_back_to_validated_coarse` (shortcut and NaN), `test_bad_refinement_and_invalid_coarse_is_structured_failure`, `test_seam_union_does_not_hide_land`, `test_validator_rejects_degenerate_input` | Pass (geodesic reading). See QA-002 for the planar reading. |
| No feasible route is returned without passing validation (zones) | `test_zone_kinds_block_the_canal` (polygon, circle, buffer-only), `test_zone_touching_route_line_is_never_entered`, fuzz test | Pass, except **QA-001** (buffered zones near ±180° or the poles) |
| Structured no-route result with a reason code (FR-3) | `test_no_route_cases_are_structured`, `test_zone_over_whole_corridor_and_detours_is_structured_failure`, `test_zone_containing_route_point_is_constraint_conflict` (origin, waypoint, destination), `test_legacy_route_no_route_is_structured` | Pass. **QA-003** produces false negatives. |
| Waypoints visited in order within tolerance (FR-5) | `test_waypoints_visited_in_order_even_when_detour`, `test_duplicate_and_coincident_waypoints` (snapped waypoints are exact vertices, tolerance 0); snap distance reported (`unit/test_snap_reports_distance_and_fails_far_inland`) | Pass |
| Zones respected after reroute, incl. buffer and dates (FR-6) | `test_reroute_respects_new_zone_and_flags_previous`, `test_validity_window_boundaries_and_timezones` (inclusive start, exclusive end, naive = UTC, +05:00), `test_ignored_zones_do_not_constrain`, `test_api_zone_window_with_naive_evaluate_at` | Pass. **QA-008** applies to approvals. |
| Reproducible (FR-8) | `test_deterministic_geometry`; versions and dataset fingerprint in every response (`unit/test_api_v1.py::test_meta`) | Pass (synthetic). On real data: not verifiable without the dataset. |
| Latency, failure reason and validation summary exposed | `timings_ms`, `reason_code`/`message`/`failure_details`, `validation` checked in `assert_continuity` and `assert_structured_failure`; `test_synthetic_latency` | Pass |
| Latency target: single route p50 < 5 s, 3 candidates p50 < 15 s | Synthetic numbers below | **Not verifiable without the dataset** |
| ≤ 3 distinct candidates with explanation (FR-2) | `unit/test_shortest_uses_canal_and_alternative_avoids_it`; the fuzz test checks every candidate | Pass (synthetic) |
| Exclusion zones persisted with an audit trail (FR-4) | `test_zone_audit_trail_records_before_after_actor_and_request_id` (a refused update writes no event; deleted zones keep their history) | Pass |
| Standalone validation (FR-7) | `test_api_zone_window_with_naive_evaluate_at`, `test_rate_limit_envelope_and_scope`, `test_input_size_limits_on_lists` | Pass |
| Port catalogue with provenance (FR-1) | `unit/test_api_v1.py::test_ports_catalogue`; 404 envelope in `test_error_envelope_on_all_v1_errors` | Pass. The catalogue is a seed list (PARTIAL per status). |
| Snapping with distance and failure state | `unit/test_snap_reports_distance_and_fails_far_inland`, the `PORT_NOT_SNAPPABLE` case in `test_no_route_cases_are_structured` | Pass |
| Display simplification does not alter validated geometry | `test_returned_geometry_safe_under_planar_interpretation` | **Fail (QA-002)** |
| Concurrency-safe (no shared mutable graph state) | `test_concurrent_requests_match_serial_and_leave_graph_intact` | Pass. Throughput issue: **QA-009**. |
| Antimeridian continuity | `test_antimeridian_route_continuity_and_safety`, `test_validator_handles_exact_dateline_vertices` | Pass (representation note QA-017) |
| API error envelope, status codes, no leakage | `test_error_envelope_on_all_v1_errors` (404/405/422), `test_malformed_bodies_get_422_envelope_without_echoing_input`, `test_500_is_enveloped_and_leaks_nothing`, `test_health_readiness_and_legacy_health` (503), `test_legacy_routes_keep_fastapi_error_shape` | Pass, except **QA-005**, **QA-012** |
| DB: migrations from empty, downgrade, no drift | `test_migrations_up_down_up_and_no_model_drift`, `test_alembic_cli_uses_env_database_url` | Pass |
| Voyage workflow (Phase 4 foundation already present) | `test_voyage_state_machine`, `test_invalid_route_cannot_be_submitted`, `test_route_versions_are_immutable`, `test_approval_revalidates_against_zones_created_after_submit` | Pass, except **QA-006**, **QA-008** |
| Prediction sanity (Phase 3 baselines already present) | `test_eta_units_and_no_fabricated_interval`, `test_current_correction_direction_units_and_range`, `test_fuel_cube_law_abstention_and_co2` | Pass, except **QA-013** |
| Real-data suite green; thin-land false negatives quantified | none | **Not verifiable without the dataset**. When the data arrives, re-run `tests/` and measure the QA-003 rate on real coastlines. |
| Testability: synthetic suite < 30 s | `tests/unit` about 12 s; `tests/qa` about 35–40 s | Pass for unit. The QA suite is under its own 60 s budget. |

## Performance (synthetic engine, laptop-class CPU, in-process)

Measurements are from `tests/qa/test_qa_perf_reliability.py`. Run it with `-s` to print them. The numbers vary by about 2× with machine load, because other agents were running during the review.

| Measurement | p50 |
|---|---|
| Canal world (659 nodes / 2,425 edges): single route (`max_alternatives=1`) | 60–150 ms |
| Canal world: 3 candidates | 170–240 ms |
| Canal world: 3 candidates with a zone that closes the canal (long detour) | about 820–920 ms |
| Per-request graph copy (`request_graph()`), canal world | about 6 ms |
| Per-request graph copy, constrained, canal world | about 7–12 ms |
| Production-size 3.5° lattice (4,326 nodes / about 17,000 edges): graph copy | about 50–70 ms |
| Production-size lattice: first constrained request (one-time cost of building the edge-geometry cache) | about 0.7 s |
| Production-size lattice: later constrained copies | about 55–60 ms |
| Graph build from geometry for the global synthetic lattice | about 1.6–3.4 s |
| `/routes/validate` with 20,000 points, synthetic | about 0.4 s |
| `/routes/validate` with 20,000 points and one zone, synthetic | about 0.8 s |

- Timing breakdown: refinement and validation take 70–85% of the request time (`timings_ms.refine_validate_ms`). Copying the graph is small next to that.
- Concurrency: see QA-009. 8 parallel requests take about 3× longer in total than the same requests run one after another.

## Re-verification

Findings go to A0. After each fix, remove the matching `xfail` marker. Strict xfail turns an unexpected pass into a failure, so a forgotten marker is caught. When the dataset arrives, run the real-data suite and re-measure latency and QA-003.

---

## Resolution log (A0, 2026-12-11)

| ID | Resolution | Verified by |
|---|---|---|
| QA-001 | Buffers that would reach ±180° or the poles are rejected (`UNSUPPORTED_GEOMETRY`) before projecting. Validity and longitude span are re-checked after buffering. | `test_buffered_zone_near_antimeridian_or_pole` (xfail removed) |
| QA-002 | Published geometry is densified to ≤ 20 km straight pieces, and the final gate validates exactly what is returned. | `test_returned_geometry_safe_under_planar_interpretation` |
| QA-003 | Every coarse leg is checked with the exact water+zone test (cached per edge). Failing edges and connectors are removed and A* is retried (≤ 12 iterations). Direct line-of-sight uses the exact test. | `test_thin_strip_in_open_sea_is_routable` |
| QA-004 | `httpx` and `httpcore` loggers are set to WARNING, so request URLs carrying `apikey` are never logged. | `test_api_key_never_logged` |
| QA-005 | A shared `LonLatPair` type (finite, in range, exactly 2 values) is used for every coordinate list. Deleting a referenced vessel → 409 `CONFLICT`. A generic IntegrityError → 409. | `test_bad_input_is_4xx_not_500` |
| QA-006 | A `UTCDateTime` column type stores naive UTC on SQLite and returns aware UTC. | `test_voyage_departure_time_round_trips_as_same_instant` |
| QA-007 | Readiness is checked on legacy `/route`, `/route/debug` and every voyage endpoint that uses the engine. | `test_endpoints_refuse_while_engine_not_ready` |
| QA-008 | Submit and approve validate against zones in force at any time during the voyage window: departure (or now) + distance / vessel service speed. If no vessel is set, a conservative 6 kn is used. | `test_approval_considers_zones_effective_during_the_voyage` |
| QA-011 | A `Content-Length` above 8 MiB → 413 `PAYLOAD_TOO_LARGE`. Chunked bodies without a length are not limited yet (deployment proxy limit, P6-OPS). | `test_oversized_body_rejected` |
| QA-012 | Every error envelope sets the `X-Request-ID` header. | `test_500_response_carries_request_id_header` |
| QA-013 | ETA abstains when an opposing current exceeds STW. The upper sensitivity bound is reported as unbounded when 2× the current exceeds STW. | `test_eta_abstains_when_vessel_cannot_make_headway` |
| QA-015 | The client request ID is truncated to 64 characters and accepted only if it matches `[A-Za-z0-9._-]`; otherwise a new ID is generated. | existing request-id test |
| QA-009, 010, 014, 016, 017 | Open, tracked in `planning.md` (P6-OPS: process scaling, shared rate limiter; ADR-07 pickle accepted; legacy `ValueError` text is the intended user-facing inland-point message; antimeridian segment convention to be documented in the API reference). | — |
