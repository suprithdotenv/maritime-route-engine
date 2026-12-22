# VoyageIQ production-readiness audit

Audit of branch `feature/phase1-routing-foundation` at commit `68db23b` (2026-12-22), before production
hardening, with the fix for each finding. Every finding below was reproduced or measured on this machine
(Fedora, 16 GB RAM, Python 3.12, real OSM dataset); none is hypothetical.

Severity: **Critical** = takes the service down or lets any visitor damage other users' results;
**High** = likely outage, abuse or data loss under public traffic; **Medium** = operational risk or degraded
UX; **Low** = hygiene.

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| PRA-001 | Critical | Concurrent requests segfault the process | Fixed |
| PRA-002 | Critical | Anonymous visitors can change exclusion zones that apply to everyone | Fixed |
| PRA-003 | High | No compute timeout, no concurrency limit; health checks starve | Fixed |
| PRA-004 | High | 6.6–7.0 GB RSS at startup (peak 7.6 GB) | Fixed (3.5 GB) |
| PRA-005 | High | Unbounded route-set persistence (disk growth per request) | Fixed |
| PRA-006 | High | Legacy `/route` and public `/route/debug` bypass rate limits | Fixed |
| PRA-007 | High | Graph silently rebuilt at startup; pickle unpickled unverified | Fixed |
| PRA-008 | High | Cold harbour connections took up to 93 s; arbitrary fjord harbours timed out | Fixed (narrowest archipelago channels remain a documented limitation) |
| PRA-009 | High | Request body limit bypassable with chunked encoding | Fixed |
| PRA-010 | High | Rate limiter keyed on proxy IP; unbounded key table | Fixed |
| PRA-011 | High | Frontend dev dependency with critical advisory (Vite) | Fixed |
| PRA-012 | Medium | No security headers, no liveness endpoint, no request ids, text logs | Fixed |
| PRA-013 | Medium | Unpinned dependencies; pytest in runtime requirements; unused aiofiles | Fixed |
| PRA-014 | Medium | No container images, no CI, no deployment story | Fixed |
| PRA-015 | Medium | Frontend: no timeouts or retries; errors say "Is the backend running?" | Fixed |
| PRA-016 | Medium | Configuration hard-coded; dev CORS defaults in production | Fixed |
| PRA-017 | Medium | Readiness leaked server file paths in error details | Fixed |
| PRA-018 | Medium | Legacy route response regressed: passage ids instead of names | Fixed |
| PRA-019 | Low | ~25 one-off debug scripts in `scripts/`; template assets unused | Partially (assets removed; scripts excluded from lint and image) |
| PRA-020 | Low | README outdated (Python 3.13, Panama "supported", first-run graph build) | Fixed |
| PRA-021 | Info | Not certified navigation software: no bathymetry, draft, weather, traffic | Documented |
| PRA-022 | Low | Mobile: engine-status pill hidden below `sm` breakpoint | Open (cosmetic) |

## Details

### PRA-001 — Critical — concurrent requests crash the process
- **Files:** `app/geo/spatial_index.py`, `app/routing/engine.py`, all FastAPI sync handlers.
- **Evidence:** `pytest tests` exited with signal 11 (exit 139) in `tests/qa` concurrency tests. A standalone
  repro with 12 threads calling predicates on shared `shapely.prepare`d polygons core-dumped 3/3 runs; the
  same code without prepared geometries 0/3. Through `engine.validate` on high-vertex polygons, 2/3 ungated
  runs crashed. FastAPI runs sync endpoints on a 40-thread pool, so two simultaneous users were enough.
- **Root cause:** GEOS prepared geometries cache lazily-built internal indexes and are not thread-safe.
- **Fix:** process-wide re-entrant `ComputeGate` (`app/core/concurrency.py`) around every computation; a
  bounded wait queue (`VOYAGEIQ_ROUTE_QUEUE_MAX`, default 8) and wait timeout (30 s, later 75 s — see
  PRI-001 below); callers beyond that get
  `503 ENGINE_BUSY` with `Retry-After`. Scaling is by processes/replicas, not threads (docs/ARCHITECTURE.md).
- **Verification:** `tests/unit/test_production_hardening.py::test_concurrent_requests_do_not_crash_process`
  (subprocess, 40 rounds × 12 threads): 0 crashes; 16 parallel HTTP requests against the container: no
  crash, 9 served, 7 rejected with 503, container restart count 0.

### PRA-002 — Critical — anonymous writes to shared state
- **Files:** `app/api/v1/router.py` (zones), `app/api/v1/vessels.py`, `app/api/v1/voyages.py`.
- **Evidence:** `POST /api/v1/constraints/exclusion-zones` without credentials created a zone that is applied,
  by default (`use_saved_zones`), to every other user's routes; `DELETE` removed anyone's zones.
- **Fix:** `VOYAGEIQ_WRITE_ACCESS=open|token|disabled` (production default `token`; `open` is refused at
  startup in production). Operator writes need `Authorization: Bearer $VOYAGEIQ_ADMIN_TOKEN` (≥ 24 chars,
  constant-time compare). Visitors keep their own zones/vessels in the browser and send them inline
  (`constraints.inline_zones`, `POST …/exclusion-zones/preview`, inline `vessel` in `/routes/evaluate`).
- **Verification:** unit tests for 401/403/disabled; container: no token → 401, wrong token → 403, preview
  and inline zone (closing Suez re-routes Mumbai→Alexandria via Gibraltar, 23,267 km) → 200.

### PRA-003 — High — no compute bound
- **Evidence:** cold New York→Piraeus took 93.2 s, holding a worker thread; health checks shared the pool.
- **Fix:** cooperative `ComputeBudget` (default 60 s) checked in the graph, connector, refinement and
  validation loops; alternatives are dropped with a warning when less than half the budget remains;
  otherwise `503 ROUTE_TIMEOUT`. `/api/v1/live` is `async` (event loop), so liveness never waits for the pool.

### PRA-004 — High — memory
- **Evidence:** GeoPandas load of 53,324 polygons / 79.9 M coordinates: RSS 6.6–7.0 GB, peak 7.6 GB, 8.7 s.
- **Fix:** stream the GeoParquet by record batches into Shapely, release Arrow buffers and `malloc_trim`
  (`app/geo/data_loader.py`). Geometries verified bit-identical (`equals_exact`, tolerance 0).
- **Result:** ready at 3,549 MB RSS in 5.4 s (benchmark), ~3.85–4.2 GB under load. An 8 GB host is enough.

### PRA-005 — High — unbounded persistence
- Every candidates/reroute request stores its route set (up to ~150 KB; needed later by evaluate and
  reroute) and nothing ever deleted them. API clients can send `persist: false`; an hourly retention sweep (`VOYAGEIQ_ROUTE_SET_RETENTION_HOURS`, default 72; sets referenced by
  voyages are kept), index migration `0004`, SQLite WAL + busy timeout.

### PRA-006 — High — legacy endpoints
- `/route` and `/api/route` had no rate limit; `/route/debug` exposed internals publicly. Both now go through
  the route limiter; debug returns 404 unless `VOYAGEIQ_ENABLE_DEBUG_ENDPOINTS=true` (default off in prod).

### PRA-007 — High — data artifacts
- Missing/stale graph cache triggered a multi-minute rebuild inside the server; the pickle was unpickled
  without any integrity check (arbitrary code execution if the cache directory is writable by anyone else).
- **Fix:** `scripts/data_pipeline.py` builds artifacts offline and writes `artifacts.manifest.json`
  (SHA-256, sizes, dataset version). At startup the graph's checksum is verified **before** unpickling;
  production never rebuilds; failures produce stable reason codes (`GRAPH_CACHE_MISSING`, `…_STALE`,
  `…_CORRUPT`, `ARTIFACT_CORRUPT`, `WATER_POLYGONS_MISSING`, …) in readiness, with paths only in logs.

### PRA-008 — High — slow cold harbour connections
- Profiling cold NY→Piraeus: 102 of 110 s in `_connect_by_water_path` (raster repair; 67 s in STRtree point
  queries). Arbitrary (non-catalogue) harbours: Oslo, Vancouver and Stockholm timed out at the 60 s budget, and
  the budget was overrun by up to 13 s.
- **Fixes:** (1) connectors for the 25 catalogue ports precomputed by the pipeline (`port_connectors.json`,
  213 s offline) and loaded at startup; (2) lazy tiled water raster with array A* and budget checks
  (`app/routing/corridor_repair.py`); (3) `points_in_water` uses prepared polygons via `intersects_xy`
  (9.9× faster, 0 mismatches on 247,902 real points); (4) seam fallback unions only touching polygons.
- **Result (cold, 60 s budget):** NY→Piraeus 93.2 s → 5.4 s; Rotterdam→Hamburg 26.7 s → 1.5 s;
  Oslo→Gothenburg timeout → 25.9 s; Vancouver→Seattle timeout → 22.3 s; Kiel→Gdansk 51.6 s → 15.8 s.
  Stockholm's inner harbour returns `PORT_NOT_CONNECTABLE` (channels narrower than the 0.004° finest raster)
  in 53 s — documented limitation; users can place the point in the outer archipelago.

### PRA-009 — High — body size
- Limit was checked only via `Content-Length`; a chunked body streamed unbounded into memory. ASGI
  `BodySizeLimit` now counts bytes as they arrive → `413 PAYLOAD_TOO_LARGE`; nginx also caps at 2 MiB.

### PRA-010 — High — rate limiting behind proxies
- Behind a proxy every user shared the proxy IP; the key table grew without bound. uvicorn now honours
  `X-Forwarded-For` only from `FORWARDED_ALLOW_IPS`; nginx trusts it only from the configured TLS proxy
  address (`REAL_IP_FROM`). A forged header no longer bypasses the limit (verified against the container:
  30 accepted then 429 with `Retry-After`). The limiter sweeps idle keys and caps the table.

### PRA-011 — High — frontend supply chain
- `npm audit`: critical Vite dev-server advisory GHSA-p4f5-76q4-ffq7 (and vitest/tinypool). Upgraded;
  `npm audit` reports 0 vulnerabilities. CI fails on high or critical.

### PRA-012 … PRA-018 — Medium
- **012:** security headers (nosniff, frame DENY, referrer, permissions, COOP; CSP on UI), `/api/v1/live`,
  `X-Request-ID` propagated and logged, JSON logs in production.
- **013:** `requirements.in` → pinned `requirements.txt`; dev tools moved to `requirements-dev.txt`;
  `pip-audit`: no known vulnerabilities.
- **014:** Dockerfiles, Compose (local + production with Caddy TLS), CI and gated release workflow.
- **015:** timeouts (150 s routes, 20 s reads), GET retries with backoff, one ENGINE_BUSY retry honouring
  `Retry-After`, specific messages for timeouts, network errors, 413/502/503/504.
- **016:** all settings via environment (`.env.example`); `settings.problems()` stops startup on invalid or
  unsafe production config (`*` CORS, open writes, short token).
- **017:** readiness exposes reason codes, never filesystem paths.
- **018:** legacy `traversed_chokepoints` returned passage ids since `f617aa9`; restored names (caught by the
  real-data tests, which had been failing).

### Independent review round (PRI-001 … PRI-019)

An independent reviewer re-tested the hardened build (docs/PRODUCTION_REVIEW.md, PRODUCTION_ISSUES.md) and
found that some fixes above did not hold under adversarial use. Fixed in commits `e987ddc` and `f46533b`:

- **PRI-001 (High) — one client could starve everyone:** a cold arbitrary-point request held the single
  engine for 84 s; other users got 503 after waiting 30 s. Now: per-client fair share (1 computation in flight
  or queued, 120 engine-seconds / 10 min, IPv6 per /64), 30 s cap per harbour search, queue wait 75 s > budget,
  and a faster exact water test (seam union clipped to the segment box: 0 mismatches on 4,000 real segments,
  9.3× faster). Same scenario: heavy request 8.2 s, the client's extra requests 429, others served ≤ 6.6 s.
- **PRI-002 (High) — the 60 s budget was not enforced** inside the exact water test, refinement graph
  building or validation (90 s routes, 65.5 s validation). Checks added there; 20,000-point validation now
  57.9 s; polylines above 200,000 km rejected.
- **PRI-003 (Medium) — memory:** GEOS prepared indexes grow to 7.7 GB when all coastlines are touched; a
  watchdog resets them above 5,000 MB RSS (0.1 s). 96 varied requests: peak 5.24 GB under the 6 GB limit.
- **PRI-006 (Medium) — Rotterdam→Hamburg 727–999 km:** refined legs were discarded when a single segment
  clipped land; failing segments are now repaired. 530–600 km depending on endpoints (great circle 415 km).
  64 routes / 347,018 one-km samples: 0 dry points.
- **Medium/Low:** tested backup/restore scripts (PRI-004), start with the installed dataset when storage
  is unreachable (005), safe compose defaults (008), SHA-pinned actions, both images scanned, `:latest` only
  for tags, automatic rollback (009/010), stored route-set cap (011), labels (012), bounded caches (013),
  headers on early responses (014), HTTPS-only redirects and manifest pin (015), API docs off in production
  (016), prune tests (017), docs corrected (018), read-only application code (019).
- **PRI-007:** Stockholm's inner harbour still returns `PORT_NOT_CONNECTABLE` (documented limitation);
  Oslo and Vancouver now connect (12 s, 4 s cold).

### PRA-021 — not for navigation
VoyageIQ is decision support, not certified navigation software (not ECDIS, not IHO S-57/S-101). It does not
know water depth, vessel draft or air draft, tides, weather/sea state routing, traffic separation schemes,
canal booking/convoys, piracy or sanctions zones (except user-drawn zones). The Panama Canal is not modelled:
Pacific↔Caribbean routes go around South America and are flagged. The UI shows "Decision support only — not
for navigation" permanently.
