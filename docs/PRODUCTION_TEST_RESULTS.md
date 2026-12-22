# VoyageIQ — Production Review Test Results

All checks below were run by the reviewer on 2026-12-22 against commit `29d1f32`
(branch `feature/phase1-routing-foundation`). Host: Fedora (Linux 7.3.9), 15 GB RAM shared with unrelated
containers, Python 3.12 venv, Docker 29.10.2, Compose 5.8.1. Scratch scripts are in
a local scratch directory (not committed). "Prod-mode API" means
`uvicorn app.main:app --port 8765` with `VOYAGEIQ_ENV=production`, a 33-character test token,
`VOYAGEIQ_CORS_ORIGINS=https://review.invalid`, state in the scratch directory, the real dataset in `data/`
(read only), and default limits (route 30/min, queue 8, wait 30 s, budget 60 s).

| ID | Check | Result |
|---|---|---|
| T-01 | Full Python suite with the real dataset | PASS |
| T-02 | Python suite as CI runs it (no dataset) | PASS |
| T-03 | Prod-mode API: startup time and RSS | PASS |
| T-04 | Benchmark (all scenarios) vs README claims | PASS (claims reproduced) |
| T-05 | Route spot checks through the API | PASS (quality issues → PRI-006, PRI-012) |
| T-06 | Independent land-crossing check of returned routes | PASS |
| T-07 | Old vs new point-in-water test equivalence (perf change) | PASS |
| T-08 | Inline exclusion zone blocking Suez | PASS |
| T-09 | Ruff lint | PASS |
| T-10 | Frontend typecheck, lint, tests, build | PASS (4 lint warnings) |
| T-11 | pip-audit / npm audit | PASS |
| T-12 | Rotterdam→Hamburg at refinement levels 1–3 | FAIL (quality, PRI-006) |
| T-13 | Route rate limit and 429 envelope | PASS |
| T-14 | Body limit: Content-Length and chunked (API and nginx) | PASS |
| T-15 | Headers, error envelopes, request-id sanitising, CORS, debug endpoint, docs | PASS (PRI-016 noted) |
| T-16 | Write access control (token mode) | PASS |
| T-17 | Production config refusals | PASS |
| T-18 | Startup with missing, corrupt or tampered data (reason codes, no path leak) | PASS |
| T-19 | Cold arbitrary-harbour routes | FAIL (PRI-007) |
| T-20 | Compute budget on candidates | FAIL (PRI-002) |
| T-21 | One client starving others via the compute gate | FAIL (PRI-001) |
| T-22 | `/routes/validate` cost and budget | FAIL (PRI-002) |
| T-23 | 16 concurrent route requests (GEOS gate, no crash) | PASS |
| T-24 | Graceful shutdown with a request in flight | PASS |
| T-25 | RSS after the review workload | FAIL vs docs (PRI-003) |
| T-26 | Storage per persisted route set | INFO (PRI-011) |
| T-27 | Image build, non-root, no dataset/secrets baked in | PASS (PRI-019 noted) |
| T-28 | Compose stack: readiness, UI/CSP, proxying, X-Forwarded-For handling | PASS (PRI-008 noted) |
| T-29 | `docker compose -f … -f docker-compose.prod.yml config` | PASS |
| T-30 | Documented backup and restore | FAIL (PRI-004) |
| T-31 | Route-set retention sweep | PASS (manual; untested in suite, PRI-017) |
| T-32 | Backend down / restart behaviour via nginx | PASS (doc mismatch, PRI-018) |
| T-33 | Start with valid local data but unreachable object storage | FAIL (PRI-005) |
| T-34 | CI container smoke test reproduced locally (no dataset) | PASS |
| T-35 | Data fetch: HTTPS enforcement, all-or-nothing with a corrupt remote file | PASS |
| T-36 | Secrets / datasets in git (tree and history) | PASS (regex scan; gitleaks NOT VERIFIED) |
| T-37 | gitleaks, Trivy, GitHub-hosted CI run | NOT VERIFIED |
| T-38 | Production overlay with Caddy/TLS, real client IPs behind Caddy | NOT VERIFIED |
| T-39 | Mobile layout / browser UI walkthrough | NOT VERIFIED |
| T-40 | External public deployment | NOT DONE |

---

### T-01 Full Python suite (real data) — PASS
`pytest tests -p no:cacheprovider -q -x` → `182 passed, 1 warning in 37.56s` (0 skipped; the dataset is present).

### T-02 CI-equivalent suite (no dataset) — PASS
`VOYAGEIQ_PRELOAD=off VOYAGEIQ_DATA_DIR=<empty dir> pytest tests -q -p no:cacheprovider -rs` →
`163 passed, 19 skipped` (skips: test_api 6, test_data_loading 3, test_global_routing 3, test_narrow_passages 5,
test_regional_refinement 2 — "OSM water polygon dataset not present").

### T-03 Prod-mode startup — PASS
Blocking preload, from process start to `/api/v1/health` = 200: **5.06 s**. RSS at ready: `VmRSS 3695560 kB`
(3.52 GiB), `VmHWM 4068032 kB`. In the container (T-28): `Routing engine ready in 3.8s`, `docker stats`
3.469 GiB, and ready through nginx 7.8 s after `docker compose up -d`.

### T-04 Benchmark — PASS (README numbers reproduced)
`python -m scripts.benchmark --json …/bench.json` (all scenarios, level 1, 3 alternatives):
startup `total_s 4.56`, `rss_ready_mb 3550`, `peak RSS: 4702 MB`.

| Scenario | first | repeat | km | README claim |
|---|---|---|---|---|
| Port Said–Suez | 0.12 s | 0.10 s | 157.96 | 0.1 s / 158 km |
| Rotterdam–Hamburg | 1.57 s | 0.33 s | 727.19 | 1.5 s / 727 km |
| Mumbai–Alexandria | 1.53 s | 1.10 s | 6978.2 | 1.5 s / 6,978 km |
| New York–Piraeus | 5.52 s | 4.17 s | 9324.95 | 5.4 s / 9,325 km |
| Shanghai–Rotterdam | 9.19 s | 8.00 s | 22126.08 | 8.9 s / 22,126 km |
| Dover–Antwerp | 3.31 s | 2.16 s | 213.05 | — |
| Dubai–Mumbai | 1.33 s | 0.94 s | 2966.1 | — |
| Singapore–Hong Kong | 1.50 s | 1.21 s | 2777.39 | — |
| LA–Tokyo | 1.98 s | 1.63 s | 9400.08 | — |
| Sydney–Rotterdam | 5.76 s | 4.99 s | 23137.48 | — |
| Balboa–Colón (Panama unsupported) | 9.90 s | 8.02 s | 21199.83 | — |
| Central Sahara (inland) | 0.0 s | 0.0 s | PORT_NOT_SNAPPABLE | — |

### T-05 Route spot checks through the prod-mode API — PASS
`python3 routes.py` (POST `/api/v1/routes/candidates`, `persist:false`):
```
mumbai-alexandria: 200 1.50s ok n=2 [Shortest 6978.2 km via bab_el_mandeb,suez_canal; Avoids Bab-el-Mandeb 23281.41 km via gibraltar]
mumbai-alexandria-repeat: 200 1.07s ok
rotterdam-hamburg: 200 1.47s ok n=2 [('Shortest distance', 727.19), ('Shortest distance', 993.94)]   <- PRI-006, PRI-012
portsaid-suez: 200 0.11s ok 157.96 km [suez_canal]
newyork-piraeus: 200 5.40s ok n=3
shanghai-rotterdam: 200 9.00s ok n=3 (22126 / 23807 / 28075 km)
inland-madrid: 200 0.00s no_feasible_route PORT_NOT_SNAPPABLE
mumbai-alexandria-suez-blocked: 200 2.30s ok n=3 (22796 / 23267 / 26054 km, via Gibraltar only)
dest-inside-zone: 200 0.00s no_feasible_route CONSTRAINT_CONFLICT
```

### T-06 Independent land-crossing check — PASS
With the API stopped, `landcheck.py` loaded the real dataset and, for **17 returned candidates** (all of T-05 plus
the persisted Shanghai→Rotterdam), sampled every segment along the WGS84 geodesic at about 1 km
(**290,000+ points**). Each point was tested with `STRtree.query(predicate="intersects")` (the pre-change
method, independent of the new `points_in_water`), and `segment_in_water_exact` was run per segment.
Result: `TOTAL problem segments: 0` (every route: `segs_with_dry_1km_sample=0 segs_failing_exact=0`). Peak RSS
of the checker: 3.99 GB.

### T-07 Perf-change equivalence (intersects_xy point test) — PASS
In the same run, `points_in_water` (new: bounding-box query + `intersects_xy` on prepared polygons) was compared
with the old predicate query on all ~290k sample points: **0 mismatches**. Code review of
`corridor_repair.py` (lazy tiles + array A*): same 8-connectivity and costs, the same "wet cell with a wet
neighbour" rule as the old graph, an admissible and consistent heuristic, and the same edge-removal retry loop.
Review of the seam filter in `segment_in_water_exact`: polygons that do not intersect the line cannot cover any
of its points, so filtering before `union_all` does not change the result. No semantic regression found.

### T-08 Suez exclusion zone — PASS
Planar intersection of each blocked-Suez candidate with the zone box (31.9–32.9 E, 29.7–31.5 N): all `False`.
The unblocked rank 1 intersects it (`True`), as expected. A destination inside the zone gives `CONSTRAINT_CONFLICT`.

### T-09 Lint — PASS
`uvx ruff@latest check app tests scripts/data_pipeline.py scripts/benchmark.py` → `All checks passed!`

### T-10 Frontend — PASS
`npm run typecheck && npm run lint && npm test && npx vite build` → tsc clean; oxlint 4 warnings
(`react(set-state-in-effect)` ×3, `react(only-export-components)` ×1); vitest `2 files, 11 tests passed`;
vite build `index-DXblGBVN.js 481.83 kB (gzip 145.44 kB)`. The API client (`frontend/src/services/api.ts`) was
reviewed: 20 s read / 150 s route timeouts, 2 GET retries on network errors and 502/503/504, one ENGINE_BUSY
retry honouring Retry-After ≤ 15 s, and plain-language messages for 413, 5xx and non-JSON responses.

### T-11 Dependency audits — PASS
`pip-audit -r requirements.txt --strict` → `No known vulnerabilities found`; `npm audit --audit-level=high` →
`found 0 vulnerabilities`.

### T-12 Rotterdam→Hamburg quality — FAIL (PRI-006)
`python -m scripts.benchmark --levels 1 2 3 --only "Rotterdam-Hamburg"` → 727.19 km at L1, L2 and L3; the
great circle is 414.8 km (`pyproj Geod.inv`). Candidate legs: `geometry_source: coarse_fallback`, coarse path
via `[4.13, 55.03]`.

### T-13 Rate limit — PASS
33 inland route requests from one IP: 21 × 200 then 12 × 429 (9 earlier requests already counted in the
window). Response: `HTTP/1.1 429`, `retry-after: 21`, body
`{"error":{"code":"RATE_LIMITED","message":"Route computation is limited to 30 requests per minute.","details":{"retry_after_s":21,"scope":"route computation"},"request_id":"…"}}`.

### T-14 Body limits — PASS
3.0 MB JSON: Content-Length → 413 `PAYLOAD_TOO_LARGE` envelope; `Transfer-Encoding: chunked` → 413 envelope
(v1), `{"detail":"Request body exceeds 2097152 bytes."}` 413 (legacy `/route`), 413 on the write endpoint
without a token. Through nginx (chunked) → nginx HTML 413.

### T-15 Headers, envelopes, misc — PASS
`/api/v1/live`: `x-content-type-options`, `referrer-policy`, `x-frame-options: DENY`, `permissions-policy`,
`cross-origin-opener-policy`, `x-request-id`. 404 → `NOT_FOUND` envelope. Bad JSON → 422 `VALIDATION_ERROR`
without the input echoed. `X-Request-ID: good-id_1.2` is echoed; a header containing CR/LF was not echoed.
`/route/debug` → 404 in production. CORS preflight from `https://evil.example` → 400 with no
allow-origin; from the configured origin → `access-control-allow-origin: https://review.invalid`. `/docs` and
`/openapi.json` → 200 in production (PRI-016).

### T-16 Write access (token mode) — PASS
Zone create: no auth → 401 `WRITE_ACCESS_REQUIRED`; wrong bearer → 403; correct → 201; delete without auth →
401; delete with token → 204; `POST /api/v1/vessels` and `/api/v1/voyages` without auth → 401. All mutating v1
routes reviewed: zones, vessels and voyages carry `require_write_access`; candidates, validate, reroute,
evaluate and route-conditions carry the route limiter; preview has only the general limit.

### T-17 Production config refusals — PASS
`VOYAGEIQ_ENV=production` plus: `WRITE_ACCESS=open` → `Configuration error: VOYAGEIQ_WRITE_ACCESS=open is not allowed in production` and
`Application startup failed. Exiting.`; `CORS_ORIGINS=*,https://a.example` → `must list explicit origins in production, not '*'`;
`ADMIN_TOKEN=short` and empty token → `requires VOYAGEIQ_ADMIN_TOKEN of at least 24 characters`, exit 3;
`WRITE_ACCESS=disabled` without a token → starts.

### T-18 Missing, corrupt or tampered data — PASS
Scratch data dirs (copies; the parquet symlinked read-only), background preload:

| Case | `/api/v1/health` | Route request |
|---|---|---|
| no files | 503, `engine_reason_code: WATER_POLYGONS_MISSING` | 503 `ENGINE_UNAVAILABLE` `{reason_code}` |
| truncated parquet | 503, `WATER_POLYGONS_UNREADABLE` | 503 `ENGINE_UNAVAILABLE` |
| 1 byte flipped in graph pickle | 503, `ARTIFACT_CORRUPT` (not unpickled) | 503 `ENGINE_UNAVAILABLE` |
| manifest removed | 503, `ARTIFACT_MANIFEST_MISSING` | 503 `ENGINE_UNAVAILABLE` |

File paths appear only in server logs, never in responses.

### T-19 Cold arbitrary-harbour routes — FAIL (PRI-007)
`cold.py` (`max_alternatives:1`):
```
oslo-gothenburg (10.73,59.90→11.94,57.70): 12.9s PORT_NOT_CONNECTABLE
vancouver-seattle (-123.11,49.29→-122.35,47.61): 8.4s PORT_NOT_CONNECTABLE  (failure_details.point = [-123.11, 49.29])
stockholm-inner-helsinki (18.08,59.32→24.95,60.16): 29.0s PORT_NOT_CONNECTABLE
kiel-gdansk (10.15,54.33→18.66,54.40): 14.9s ok 701.58 km
oslo → (8.0,57.5): 4.8s ok 781.86 km;  (-125,48) → seattle: 1.5s ok 649.13 km
```
Other cold Stockholm points: 18.06,59.325 0.1 s; 18.12,59.305 5.2 s; 18.16,59.335 15.9 s; **17.95,59.33 → 503 after 90.3 s**.

### T-20 Compute budget (candidates) — FAIL (PRI-002)
17.95,59.33 → Helsinki: HTTP 503 after 90.3 s (budget 60 s). Log:
`"Route computation stopped: Route computation exceeded its 60 s budget during refinement."` The repeat
(connector now cached) took 7.69 s and returned ok, 422.75 km, `coarse_fallback`, snapped 7.69 km away.

### T-21 One client starving others — FAIL (PRI-001)
`dos.py`: 3 cold requests from `10.3.3.3`, then 3 Port Said→Suez requests from `10.4.4.0-2`:
```
('attacker1', 503, 'ENGINE_BUSY', 30.0s)  ('attacker2', 503, 'ENGINE_BUSY', 30.0s)
('victim0', 503, 'ENGINE_BUSY', 30.0s)    ('victim1', 503, 'ENGINE_BUSY', 30.0s)    ('victim2', 503, 'ENGINE_BUSY', 30.0s)
('attacker0', 503, 'ROUTE_TIMEOUT', 84.1s)
```

### T-22 `/routes/validate` cost — FAIL (PRI-002)
| Input | HTTP | Time |
|---|---|---|
| 200 pts (segments over land) | 200 | 0.33 s |
| 2,000 pts (over land) | 200 | 3.16 s (391 KB response) |
| 2,000 pts all-water | 200 | 3.66 s |
| 20,000 pts all-water | 200 | 35.3 s |
| 5,000 pts + 50 inline zones (1,000 vertices, 500 km buffer) | 200 | 35.4 s |
| 15,000 pts + 50 zones | 200 | 55.9 s |
| **20,000 pts + 50 zones (1.2 MB body)** | **200** | **65.5 s** (budget 60 s not applied) |

### T-23 Concurrency (16 parallel requests, compose stack, direct port) — PASS
`conc.py` (16 threads, distinct XFF): `{(200,'ok'): 9, (503,'ENGINE_BUSY'): 7}`, max latency 8.1 s. The
backend stayed healthy (no GEOS crash) and readiness was `ready` afterwards; container memory 3.894 GiB.

### T-24 Graceful shutdown — PASS
SIGTERM 2 s into a Shanghai→Rotterdam request: the request completed `200 7.87s`, and the process exited 6.0 s
after the signal with `Application shutdown complete.` In compose: `docker compose stop backend` took 1.1 s
while idle.

### T-25 RSS after the review workload — FAIL vs docs (PRI-003)
Prod-mode API after T-05, T-13 … T-22: `VmRSS 5464328 kB`, `VmHWM 5585240 kB`. Docs claim 4.5 GB steady, 4.7 GB
peak; the compose limit is 6 GB.

### T-26 Storage per persisted route set — INFO (PRI-011)
`persist` defaulted to true. Shanghai→Rotterdam ×3: WAL 210 KB → 729 KB (about 173 KB each); response 147,154 B;
7.78 s per repeat.

### T-27 Images — PASS
`docker compose build` → `voyageiq-api:local` (995 MB) and `voyageiq-web:local` built. API `User=voyageiq`,
web `User=101`. `/data/cache` in the image is empty. `find / -name "*.parquet" -o -name "*.pickle" -o -name ".env" -o -name "*.db"`
→ only test fixtures inside site-packages (pyarrow/pyogrio/shapely) and proj.db. `/app/app` is owned by
`voyageiq` (PRI-019). The web image contains only `index.html`, `50x.html`, `favicon.svg` and hashed assets.

### T-28 Compose stack — PASS (PRI-008 noted)
`docker compose up -d` → backend healthy, health 200 through nginx in 7.8 s. `/` has the CSP
(`script-src 'self'; frame-ancestors 'none'; connect-src 'self' https://commons.wikimedia.org https://graph.mapillary.com`),
`X-Frame-Options: DENY`, `Cache-Control: no-cache`, `Server: nginx` (no version). A route through nginx gives
200 in 0.16 s. X-Forwarded-For sent to nginx (`1.1.1.1`, `2.2.2.2`) was ignored and the backend logged
`client=172.22.0.1`. Sent directly to `127.0.0.1:8000` it was trusted: `client=3.3.3.3`, `client=4.4.4.4`
(`FORWARDED_ALLOW_IPS="*"`, localhost-only port).

### T-29 Production compose config — PASS
`DOMAIN=review.invalid VOYAGEIQ_ADMIN_TOKEN=<dummy> VOYAGEIQ_DATA_BASE_URL=https://data.invalid/x docker compose -f docker-compose.yml -f docker-compose.prod.yml config`
→ rc 0: backend has no published ports, uses the `data:/data` and `state:/state` volumes, `start_period: 15m0s`,
`mem_limit 6 GiB`; only caddy publishes 80, 443 and 443/udp; frontend `REAL_IP_FROM: 172.31.250.10/32`. Without
env vars: `required variable VOYAGEIQ_ADMIN_TOKEN is missing a value` and `required variable DOMAIN is missing a value`.

### T-30 Backup and restore per OPERATIONS.md — FAIL (PRI-004)
Backup command → ok (348 KB). Restore via `docker cp` while stopped → `voyageiq.db` owned `1000:1000`. Health
200, GET zones ok, POST zone → `500 INTERNAL_ERROR`; log `OperationalError: attempt to write a readonly database`
(3 occurrences). After a root `chown` it still failed until `docker compose restart backend`. Afterwards the
reviewer cleaned up its test zone and backup file.

### T-31 Retention sweep — PASS (manual)
`prune_route_sets` on the scratch DB: before 4, pruned at 72 h = 0, pruned at 0.01 h = 4, after 0.

### T-32 Backend down / restart — PASS
`docker compose stop backend` → nginx `504 Gateway Time-out` (HTML; the frontend client maps 502/503/504 to "temporarily
unavailable"). `docker compose start backend` → health 200 through nginx after 6.6 s. DEPLOYMENT.md says 502
(PRI-018).

### T-33 Object storage unreachable — FAIL (PRI-005)
`docker run -v data/cache:/data/cache:ro -e VOYAGEIQ_DATA_BASE_URL=https://127.0.0.1:9/voyageiq … voyageiq-api:local`
→ `exit=1`, `httpx.ConnectError: [Errno 111] Connection refused`.

### T-34 CI smoke test reproduced — PASS
`docker run -p 127.0.0.1:8001:8000 -e VOYAGEIQ_ADMIN_TOKEN=ci-token-0123456789abcdefghij -e VOYAGEIQ_CORS_ORIGINS=https://ci.invalid voyageiq-api:local`
→ `/api/v1/live` `{"status":"alive"}`, `/api/v1/health` 503 with `WATER_POLYGONS_MISSING` (the CI `grep` would
pass). The container stays `health=starting/healthy` on liveness while the engine has failed (by design).

### T-35 Data fetch safety — PASS
Local `python3 -m http.server` on 127.0.0.1 serving a "v2" manifest with a new port_connectors.json (correct
hash) listed first and a graph pickle corrupted at byte 500:
`fetch --base-url http://127.0.0.1:8799 --allow-http` → `global_graph.pickle.staged: SHA-256 mismatch. Nothing was installed.`;
`sha256sum` of the target before and after identical (`TARGET UNCHANGED`); no `.staged` files left. Without
`--allow-http` → `Refusing a non-HTTPS data URL`. `python -m scripts.data_pipeline verify` on the real data →
`OK: 4 artifacts match … (size + SHA-256, 0.9s)`. Unknown file names in a remote manifest are rejected
(code review, `data_pipeline.py:202-205`).

### T-36 Secrets and datasets in git — PASS
`git ls-files` and `git log --all --diff-filter=A --name-only` grep for `.pdf`, `data/`, `.db`, `.env`,
`.parquet`, `.pickle` → no matches (206 tracked files). Regex scan (AWS keys, private keys, GitHub/Slack/API
tokens, passwords) → none. Only placeholder tokens are present: `ci.yml:99` (CI dummy) and
`docker-compose.yml:16` (see PRI-008).

### T-37 gitleaks / Trivy / GitHub CI — NOT VERIFIED
gitleaks and trivy are not installed here, and running them would need pulling third-party images. No GitHub
Actions run was observed. Static review of the workflows found PRI-009 and PRI-010. Whether gitleaks-action
needs `pull-requests: read` on private repositories (ci.yml grants `contents: read` only) is not verified.

### T-38 Production overlay with Caddy — NOT VERIFIED
Needs a real domain, DNS, ports 80/443 and an HTTPS object-storage URL. Real-client-IP propagation
Caddy → nginx → API (rate-limit keys) was reviewed in config only.

### T-39 Mobile layout / browser walkthrough — NOT VERIFIED
Not exercised in a browser.

### T-40 External public deployment — NOT DONE
Needs the owner's VM, DNS, GHCR and GitHub environment secrets.

---

# Round 3: front-end redesign

Date 2026-12-22. Code under test: HEAD `4377c64` (front-end commits `c4e56c0`, `a809565`, `05584c9`, `4377c64`).
Environment: the already-running compose stack at http://localhost:8080 (UI + API; served entry
`/assets/index-BcmLf0ge.js`, identical hash to the local build below, so the stack serves HEAD). Phone/tablet
widths: `VITE_PROXY_TARGET=http://localhost:8080 npx vite preview --port 4174` (stopped afterwards), loaded in a
same-origin iframe of fixed width in a Chrome tab. Browser: Chrome via browser automation, one tab, at most two map
instances at a time; tab closed at the end. Route requests sent to the API in this round: 2 (well within quota).
No load testing. Only what is listed was executed.

### T-41 Frontend static checks and unit tests — PASS
- `npm run typecheck` → exit 0.
- `npx oxlint` → exit 0, 6 warnings, all `react(set-state-in-effect)` (PlaceCard.tsx:29, overlay.ts:19,
  usePlaceSearch.ts:11, PortView.tsx:76, layers.tsx:98, App.tsx:195). No errors.
- `npm test -- --run` → 3 files, 14 tests passed.

### T-42 Production build and code splitting — PASS
`npm run build` → exit 0 (vite 8.4.5, 1986 modules). Chunks: entry `index` 268.5 kB (85.3 kB gzip, React +
landing; contains no MapLibre code: `grep -c maplibre` = 0), lazy `App` (planner) 121.5 kB / 36.2 kB gzip, lazy
`HeroGlobe` 5.3 kB, lazy `CoverageMap` 2.9 kB, lazy `overlay` (MapLibre) 1,018.9 kB / 269.9 kB gzip,
`maplibre-gl-worker` .mjs 506.8 kB, CSS 126.6 kB / 21.4 kB gzip. The coverage map is mounted only near the
viewport (`WhenVisible`, rootMargin 300 px). The 1 MB MapLibre chunk is downloaded only when a map mounts.

### T-43 Served headers, CSP and worker — PASS
`curl -I http://localhost:8080/`: `Content-Security-Policy: default-src 'self'; img-src 'self' data: blob: https:;
style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:; connect-src 'self'
https://tiles.openfreemap.org https://gibs.earthdata.nasa.gov https://photon.komoot.io
https://commons.wikimedia.org https://graph.mapillary.com; font-src 'self' data:; frame-ancestors 'none';
base-uri 'self'; form-action 'self'`, `X-Frame-Options: DENY`. No `unsafe-eval`, no third-party script hosts.
Worker `/assets/maplibre-gl-worker-CLgqgpg1.mjs` → `Content-Type: application/javascript`,
`Cache-Control: public, immutable`, `nosniff`. Maps rendered under this CSP (T-44, T-45).

### T-44 Landing page, desktop (1200×1201 CSS px) — PASS with findings
Hero globe rendered (NASA GIBS imagery, showcase route lines, port dots) after ~5 s fade-in; health badge
"Routing engine online · 3,141 ocean graph nodes" (from `/api/v1/health`); no console errors. Attribution
present on both maps: globe "Imagery: NASA GIBS Blue Marble | OpenFreeMap © OpenMapTiles Data from
OpenStreetMap"; coverage map "Natural Earth | OpenFreeMap © OpenMapTiles Data from OpenStreetMap" (compact,
initially expanded). Finding: the hero hint text overprints the globe attribution (hint rect bottom 1177, attribution
top 1167) → PRI-103. `scrollWidth` 1181 < viewport (no horizontal overflow). Numbers on the page match the API:
`/meta` 6 supported passages + Panama unsupported, `/ports` 25 ports, limits max_alternatives 3 / max_waypoints 10.

### T-45 Planner uses the real API; place search — PASS
At `#/plan`: typed "Rotterdam" → catalogue result plus a Photon "Searching…" request; typed "Singapore" →
catalogue "Singapore" plus OSM places (country, city, island). Calculate → results panel: 9,209 nm, 3 routes,
5 chokepoints, "Computed 2.3 s", validation badges. Backend log: `POST path=/api/v1/routes/candidates status=200
duration_ms=2410.8`. No mocks involved. Changing the origin showed the "inputs changed since these routes were
computed" stale notice.

### T-46 Coverage map example routes — FAIL (PRI-101; fixed in b561c99, re-test T-54 PASS)
Screenshot of the coverage section: a straight line at ~34°N across the whole map. `showcase-routes.json`:
LA→Tokyo max consecutive Δlon 359.8° (others 3.0–17.5°).

### T-47 Fit-to-route on first calculation (desktop) — FAIL (PRI-102; fixed in b561c99, re-test T-55 PASS)
Rotterdam→Singapore: framed view covered only Rotterdam to West Africa; the rest of the route continued under the
results panel (zoomed screenshot).

### T-48 Planner attribution, desktop — FAIL (PRI-103; fixed in b561c99, re-test T-56 PASS, residual PRI-108)
Zoomed screenshot: "Decision support only · not for navigation" pill covers the start of the attribution
("Natural Earth | O…"); "OpenMapTiles Data from OpenStreetMap" remains visible.

### T-49 Tablet 820×1180 (vite preview, iframe) — PASS with findings
Landing and planner: `scrollWidth` = 820, no element extends past the viewport. Left panel 12–392 px, map
usable. Findings: pill rect 448–708 × 1137–1168 overlaps attribution 427–810 × 1146–1170 (PRI-103); initial globe
half under the left panel (PRI-106).

### T-50 Phone 390×844 (vite preview, iframe) — PASS with findings
Landing: `scrollWidth` 371 (≤ 390), hero copy, CTAs and globe fit; no element past the right edge after scrolling
to the bottom. Planner: `scrollWidth` 390, bottom sheet open at 68svh with origin/destination/options usable;
attribution lifted above the sheet (y 216–260) but under the map button column (x 337–377, y 73–287) → PRI-103.
Not tested on a real touch device.

### T-51 WebGL failure fallbacks — PASS
In the 8080 tab, `HTMLCanvasElement.prototype.getContext` was overridden to return null for WebGL, then the hash
route was changed: landing → hero shows "Interactive globe unavailable (WebGL is off in this browser).", no map
canvas, headline and CTAs intact; coverage section → "The coverage map needs WebGL, which is unavailable in this
browser."; `#/plan` → error boundary "The route planner could not start … WebGL2 is required …" with a link back
home. Not tested: WebGL context loss during use, or a WebGL1-only browser (by code reading, `webglAvailable()`
accepts WebGL1, MapLibre 6 then throws in the constructor, which `HeroGlobe.tsx:96-98` catches → fallback).

### T-52 XSS sinks, third parties, claims (code review) — PASS
`grep` for `setHTML|innerHTML|dangerouslySetInnerHTML|insertAdjacentHTML|eval(|new Function`: popups in
HeroGlobe.tsx:144, CoverageMap.tsx:86-87, layers.tsx:60,152,186,253 escape every string through `esc()`
(overlay.ts:20-21, escapes `& < > " '`); unescaped values are `Number(...).toLocaleString()` and `buffer_km`
(validated `float` in app/api/v1/schemas.py:51). `NavigationMode.tsx:82` assigns a constant SVG string. No
`dangerouslySetInnerHTML`. Third-party hosts match docs/SECURITY.md:47-52 and DEPLOYMENT.md:103-112. "Live"
wording: only "not live vessel tracking (no AIS feed)" (NavigationMode.tsx:197,208) and the landing disclaimer;
no live-AIS claim. External links use `rel="noopener noreferrer"` (landing) / `noopener` (attribution).

### T-53 API errors surfaced in the UI — PASS
Origin "42.0, 50.5" (Caspian Sea) → Singapore: results panel shows "No feasible sea route" with code
`NO_FEASIBLE_ROUTE` and the server's explanation; the form stays usable.

### Not verified in Round 3
Real touch devices / Safari / Firefox; GPU context loss; Lighthouse scores; behaviour when OpenFreeMap or GIBS is
down (by code reading the planner reports the first map error via `onError`, MainMap.tsx:55-61); the Caddy/TLS
production overlay (T-38 still open).

## Round 3 verification of b561c99

Date 2026-12-22. Stack rebuilt by the owner; served entry `/assets/index-lDo7OtTT.js` equals the local
`npm run build` output of b561c99. One Chrome tab (closed afterwards); `vite preview --port 4174` for 390/820 px
(stopped afterwards). Route requests sent by this pass: 1.

### T-54 PRI-101 re-test — PASS
`npm test -- --run` → 4 files, 16 tests passed (new `showcase.test.ts`: unwrapped showcase routes have no
|Δlon| > 180, and at least one route crosses the antimeridian). `npm run typecheck` → exit 0; `npx oxlint` → 0 errors.
Browser, 1200 px, coverage section: zoomed screenshot shows no line across North America/Africa/Asia; the
LA→Tokyo line runs from Los Angeles to the left map edge and from the right edge to Tokyo (over the Pacific).

### T-55 PRI-102 re-test — PASS
Fresh planner, Rotterdam → Singapore, first "Calculate route" (1 request): screenshot shows the whole route with the
A and B markers in the map area between the left panel and the open results panel (9,209 nm, 3 routes).

### T-56 PRI-103 re-test — PASS (residual PRI-108)
Measured `getBoundingClientRect()` intersections of `.maplibregl-ctrl-attrib` with every visible button, aside and
scale bar:
- 1200 px, no results: attribution 751–1134 × 1127–1151; no intersections (pill included).
- 1200 px, results open: attribution 335–718; only intersection is the left panel (12–392) → "Natural Earth" dimmed
  behind the glass (zoomed screenshot); pill below the attribution, no overlap.
- 820 × 1180 (preview): attribution 371–754 × 1106–1130, pill 448–708 × 1137–1168 (no overlap); left panel 12–392
  overlaps by 21 px (PRI-108). On the first load in a resized iframe the compact attribution was collapsed to its
  "i" button; after a fresh load it was expanded.
- 390 × 844 (preview): attribution 10–324 × 216–260; no intersections (buttons at x ≥ 337). `scrollWidth` 390.
- Landing 1200 px: hint 888–1149 × 1110–1145 vs globe attribution 693–1171 × 1167–1191; no overlap.

### T-57 PRI-104 re-test — PASS
`window.fetch` overridden in the page to reject `/api/` URLs, landing re-mounted: coverage section shows "The
routing API cannot be reached right now, so the port catalogue cannot be shown. Please try again later."; no
"Loading the port catalogue" text; hero badge "Routing engine unreachable right now".

### T-58 PRI-105 re-test — PARTIAL
`/api/v1/meta` delayed 4 s in-page, coverage section scrolled into view immediately: placeholder shown for ~3 s,
then the map mounted; a MutationObserver recorded exactly 1 distinct coverage canvas over 10 s (before the fix, a
late `/meta` re-created the map). Code: `CoverageMap.tsx` tooltips still bound to `mousemove` only → touch part of
PRI-105 remains open.
