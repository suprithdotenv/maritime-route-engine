# VoyageIQ — Production Issue Register

Independent production-readiness review of branch `feature/phase1-routing-foundation` at `29d1f32`
(`git log main..HEAD`, 18 commits). Reviewer: Production Readiness Engineer. Review date: 2026-12-22.

Status lifecycle: **OPEN → IN PROGRESS → FIXED → VERIFIED**. The reviewer opens issues as OPEN; only the reviewer
sets VERIFIED, and only after re-checking. Test ids (T-xx) refer to docs/PRODUCTION_TEST_RESULTS.md.

| ID | Severity | Area | Title | Status |
|---|---|---|---|---|
| PRI-001 | High | Backend / abuse | One client can take routing down for everyone by holding the single compute gate | OPEN |
| PRI-002 | High | Backend / abuse | The compute budget is not enforced: candidates ran 84–90 s against a 60 s budget; `/routes/validate` has no budget checks | OPEN |
| PRI-003 | Medium | Performance / memory | RSS reached 5.46 GB (peak 5.59 GB) against a 6 GB container limit; docs say 4.5 GB steady, 4.7 GB peak | OPEN |
| PRI-004 | Medium | Operations | The documented database restore breaks writes (`attempt to write a readonly database`) | OPEN |
| PRI-005 | Medium | Infrastructure | The API container cannot start while object storage is unreachable, even with a valid local dataset | OPEN |
| PRI-006 | Medium | Routing quality | Rotterdam→Hamburg returns 727 km (great circle 415 km), going north to 55°N; refinement fails at every level | OPEN |
| PRI-007 | Medium | Routing / UX | Common harbour coordinates (Vancouver Coal Harbour, Gothenburg) give `PORT_NOT_CONNECTABLE` | OPEN |
| PRI-008 | Medium | Security / deploy | Base `docker-compose.yml` has a public default admin token that passes the production check, and exposes the UI on all interfaces | OPEN |
| PRI-009 | Medium | CI/CD supply chain | GitHub Actions are pinned to mutable tags in workflows that hold deploy/publish credentials; Trivy scans only the API image | OPEN |
| PRI-010 | Low | CI/CD | Deploy has no rollback when the smoke test fails; manual dispatch from any branch overwrites `:latest` | OPEN |
| PRI-011 | Low | Storage / abuse | Anonymous `persist=true` (the default) stores about 173 KB per long route set for 72 h | OPEN |
| PRI-012 | Low | Routing / UX | Candidate labels: two candidates labelled "Shortest distance", and one of them is not the shortest | OPEN |
| PRI-013 | Low | Backend | Per-process caches stop accepting entries when full (no eviction), so they can be poisoned until restart | OPEN |
| PRI-014 | Low | Backend / headers | 413 and 429 responses returned early by the middleware have no security headers | OPEN |
| PRI-015 | Low | Data pipeline | Fetch follows redirects without re-checking HTTPS; the remote manifest (source of the pickle hash) is unsigned | OPEN |
| PRI-016 | Low | Security | API docs (`/docs`, `/openapi.json`) are on by default in production and proxied publicly | OPEN |
| PRI-017 | Low | Tests | The route-set retention sweep has no automated test | OPEN |
| PRI-018 | Low | Documentation | Doc claims contradicted by measurements (cold-harbour latency, memory, restart status code, restore) | OPEN |
| PRI-019 | Low | Container hardening | Application code in the API image is owned by (writable to) the runtime user | OPEN |

---

## PRI-001 — One client can take routing down for everyone by holding the single compute gate
- **Severity:** High · **Area:** Backend / abuse protection · **Status:** OPEN
- **Evidence (T-21):** `/tmp/.../review/dos.py` against the production-mode API (`VOYAGEIQ_ENV=production`,
  default limits). One "attacker" IP (`10.3.3.3`) sent 3 cold inner-harbour requests (origin 17.97,59.31 /
  17.99,59.35 / 18.01,59.29 → Helsinki). Three "victims" from different IPs then requested Port Said→Suez (0.1 s
  when idle). Result:
  ```
  ('attacker1', 503, 'ENGINE_BUSY', 30.0 s)   ('attacker2', 503, 'ENGINE_BUSY', 30.0 s)
  ('victim0',   503, 'ENGINE_BUSY', 30.0 s)   ('victim1',   503, 'ENGINE_BUSY', 30.0 s)
  ('victim2',   503, 'ENGINE_BUSY', 30.0 s)   ('attacker0', 503, 'ROUTE_TIMEOUT', 84.1 s)
  ```
  So **one request from one IP blocked every other user for 84 s**. The per-IP limit (30 route requests/min,
  `app/core/config.py:105`) counts requests, not compute time. One IP sending requests back to back can keep the
  gate (`app/routing/engine.py:119`, one computation per process) busy all the time. The connector cache key is
  the point rounded to 1e-4° (`engine.py:196-197`), so changing a coordinate slightly defeats the cache. This
  happened again in T-20 (a single request took 90.3 s). SECURITY.md "Known gaps" only covers *distributed* attackers.
- **Impact:** Anyone with a script and a single IP can deny routing to all users of the public site. No crash,
  but the service is unusable.
- **Recommended fix:** (1) allow at most 1 in-flight or queued computation per client key; (2) rate-limit by
  cost: charge compute-seconds per IP, for example 60 s of gate time per IP per 5 min; (3) make cold harbour
  searches fail fast with a much smaller sub-budget (for example 10–15 s) and limit how many cold searches one IP
  can run per minute; (4) use the /64 prefix as the key for IPv6 clients; (5) optionally run computations in a
  worker subprocess that can be killed at a hard deadline. Add a regression test where one client's long job
  must not starve another client.

## PRI-002 — The compute budget is not enforced
- **Severity:** High · **Area:** Backend / abuse protection · **Status:** OPEN
- **Evidence:**
  - T-20: `POST /api/v1/routes/candidates` (17.95,59.33 → 24.95,60.16) returned 503 `ROUTE_TIMEOUT` after
    **90.3 s**. The log says `Route computation exceeded its 60 s budget during refinement`. T-21: 84.1 s.
    Budget checks run only at the start of each leg (`app/routing/engine.py:398`) and of each refinement level
    (`app/routing/regional_refinement.py:70`). The work between them (refinement of a whole leg plus
    `validate_route`, `engine.py:399-404`) cannot be interrupted.
  - T-22: `POST /api/v1/routes/validate` with 20,000 points + 50 inline polygon zones (1,000 vertices, 500 km
    buffer) returned **HTTP 200 after 65.5 s**. `app/routing/route_validation.py` contains no
    `ComputeBudget.check` (`grep -n ComputeBudget app/routing/route_validation.py` → no match). The budget is
    activated (`engine.py:698`) but never checked. Cost grows with points × zone complexity; 5,000 points
    took 35 s and 15,000 took 56 s.
- **Impact:** The server's maximum hold time is not bounded. Together with PRI-001 this makes the denial of
  service cheaper. nginx's 180 s read timeout still covers it today, but nothing enforces that.
- **Recommended fix:** check the budget inside the validator's per-segment loop and inside refinement graph
  construction (every N nodes/edges). Bound `/routes/validate` by total work (points × zone vertices), not only
  by point count. Add tests asserting wall time ≤ budget + small epsilon for these inputs.

## PRI-003 — Memory reaches 5.5 GB against a 6 GB limit
- **Severity:** Medium · **Area:** Performance / capacity · **Status:** OPEN
- **Evidence (T-25):** production-mode API process after this review's workload (about 60 requests:
  benchmark-style routes, cold harbours, 4 large validate requests): `VmRSS 5464328 kB`, `VmHWM 5585240 kB`.
  At ready it was `VmRSS 3695560 kB` (T-03). The benchmark (benign routes only) peaked at 4,702 MB (T-04).
  DEPLOYMENT.md:11-13 and README.md:52 claim "~4.5 GB steady, flat over 64 routes, peak 4.7 GB".
  `docker-compose.yml:24` sets `mem_limit: 6g`.
- **Impact:** Adversarial or unusual input leaves about 0.4 GB of headroom before an OOM kill. The restart then
  costs about 5 s of downtime (or a re-download, see PRI-005).
- **Recommended fix:** find what retains memory (candidates: `_water_cache` with up to 500k entries,
  `_connector_cache`, validator or zone intermediates, allocator fragmentation; try `MALLOC_ARENA_MAX=2` or
  jemalloc). Bound caches by size. Re-measure with an adversarial soak (cold points + max-size validate) and
  set `mem_limit` from that measurement. Correct the docs.

## PRI-004 — The documented database restore breaks writes
- **Severity:** Medium · **Area:** Operations · **Status:** OPEN
- **Evidence (T-30):** I followed docs/OPERATIONS.md:65-77 exactly on the local compose stack: online backup
  (`s.backup(d)`) → `docker cp` out → `dc stop backend` → `docker cp backup.db voyageiq-backend-1:/state/voyageiq.db`
  → `dc start backend`. Health returned 200, but the restored file is owned by the host uid
  (`-rw-r--r--. 1 1000 1000 ... voyageiq.db`). The API runs as uid 10001, so the next write returned
  `500 INTERNAL_ERROR`. The backend log shows `OperationalError: attempt to write a readonly database` (3×).
  After `chown`, writes still failed until the backend restarted (the pool keeps the read-only state). The
  backup step also leaves `/state/backup.db` behind in the live volume.
- **Impact:** Restore appears to work, but every zone, vessel or voyage write fails. It would be found during an
  incident, which is the worst time.
- **Recommended fix:** document and script restore as: stop backend; remove `voyageiq.db-wal`/`-shm`; copy the
  file in; `docker compose run --rm -u root --entrypoint chown backend 10001:10001 /state/voyageiq.db`; start.
  Write the backup to `/tmp` inside the container (or stream it out) and delete it afterwards. Add a
  `scripts/backup.sh`/`restore.sh` and test them.

## PRI-005 — The API cannot start while object storage is unreachable
- **Severity:** Medium · **Area:** Infrastructure / availability · **Status:** OPEN
- **Evidence (T-33):**
  `docker run -v .../data/cache:/data/cache:ro -e VOYAGEIQ_DATA_BASE_URL=https://127.0.0.1:9/voyageiq ... voyageiq-api:local`
  → `exit=1`, `httpx.ConnectError: [Errno 111] Connection refused`, even though a complete, verified dataset was
  mounted. `docker/entrypoint.sh` runs under `set -eu`, and `fetch --quick` always downloads the remote manifest
  first (`scripts/data_pipeline.py:198`).
- **Impact:** Any restart during a storage or DNS outage takes the site down: OOM (PRI-003), host reboot, a
  deploy, or `restart: unless-stopped` after a crash. Separately, on a failed first download the partially staged
  files are deleted (`data_pipeline.py:222-225`), so each restart in the loop downloads all 1.2 GB again
  (egress cost).
- **Recommended fix:** if the fetch fails and the local manifest plus files verify (`verify --quick` or the
  graph hash), log a warning and start with the local data. Only fail when no usable local dataset exists. Add
  retry with backoff before failing.

## PRI-006 — Rotterdam→Hamburg route is 75 % longer than the great circle
- **Severity:** Medium · **Area:** Routing quality · **Status:** OPEN
- **Evidence (T-12, T-05):** rank-1 candidate 727.19 km, `geometry_source: coarse_fallback`, warning
  `Leg 1: refined geometry failed validation; the validated coarse geometry is returned instead.` Coarse path:
  `[4.21,52.09] → [4.13,55.03] → [9.03,53.87] → …`, a detour north to 55°N. The great-circle distance is
  414.8 km; the realistic sea route is about 500 km. Same result at refinement levels 1, 2 and 3
  (`scripts.benchmark --levels 1 2 3 --only Rotterdam-Hamburg`). README.md:47 presents 727 km as a normal
  benchmark result. The geometry is valid: my independent land check found no crossings.
- **Impact:** For short European routes the "shortest" candidate is badly suboptimal. Planners would get ETA
  and fuel figures inflated by about 45 %.
- **Recommended fix:** find out why refined geometry fails validation for short coastal legs. Likely causes are
  the 3.5° coarse grid and the 1.2° refinement step being too coarse for the North Sea / Wadden coast. Use a
  finer refinement step near coasts, or a raster repair of the failing refined segments instead of falling back
  to coarse. Add a quality regression test (for example, ratio to the great circle below 1.4 for catalogue port
  pairs).

## PRI-007 — Common harbour coordinates cannot be connected
- **Severity:** Medium · **Area:** Routing / UX · **Status:** OPEN
- **Evidence (T-19):** `PORT_NOT_CONNECTABLE` for origin `(-123.11, 49.29)` (Vancouver, Coal Harbour /
  Burrard Inlet) → Seattle, and → `(-125, 48)`. Oslo→Gothenburg `(11.94, 57.70)` also fails, while Oslo→(8, 57.5)
  works (781.9 km). Stockholm (18.08, 59.32) fails too. Docs (PRODUCTION_READINESS_AUDIT.md:102-103) describe this
  only as "Stockholm's inner harbour / narrowest archipelago channels".
- **Impact:** Users clicking well-known port cities get "no route".
- **Recommended fix:** add the major ports in these regions to the catalogue with precomputed connectors. When
  the connection fails, offer a fallback that snaps to the nearest connectable water with an explicit warning
  and distance. Document the limitation with examples in the UI.

## PRI-008 — Base compose has a public default admin token and exposes the UI on all interfaces
- **Severity:** Medium · **Area:** Security / deployment · **Status:** OPEN
- **Evidence:** `docker-compose.yml:16`: `VOYAGEIQ_ADMIN_TOKEN: ${VOYAGEIQ_ADMIN_TOKEN:-local-compose-admin-token-change-me}`.
  The value is 35 characters, so it passes the ≥24-character production check (`config.py:139`), and the same
  file sets `VOYAGEIQ_ENV: production`. Because `:-` also replaces an *empty* value, a `.env` copied from
  `.env.example` (`VOYAGEIQ_ADMIN_TOKEN=` is empty) silently gets this public token. T-29: with that token I
  created and deleted shared zones through `http://localhost:8080`. `ports: "${VOYAGEIQ_HTTP_PORT:-8080}:8080"`
  binds all interfaces. `FORWARDED_ALLOW_IPS: "*"` plus the published `127.0.0.1:8000` make X-Forwarded-For
  spoofable from the host (T-28: `client=3.3.3.3`, `client=4.4.4.4` logged). Through nginx, every client in the
  base stack shares one rate-limit key (`client=172.22.0.1`).
- **Impact:** Anyone who runs `docker compose up` on a server (the comment in the file calls it a
  "production-like stack") exposes a write-capable API with a token published in the repository.
- **Recommended fix:** do not default the token. Use `${VOYAGEIQ_ADMIN_TOKEN:?}` or default to
  `VOYAGEIQ_WRITE_ACCESS=disabled` in the base file. Bind 8080 to `127.0.0.1` by default. Optionally reject
  known placeholder tokens in `Settings.problems()`.

## PRI-009 — Actions pinned to mutable tags; Trivy scans only the API image
- **Severity:** Medium · **Area:** CI/CD supply chain · **Status:** OPEN
- **Evidence:** `.github/workflows/ci.yml` uses `gitleaks/gitleaks-action@v2` and
  `aquasecurity/trivy-action@0.28.0`; ci.yml and release.yml use `docker/build-push-action@v6`,
  `docker/login-action@v3` and `docker/setup-buildx-action@v3`. All are tag references, not commit SHAs.
  `release.yml` runs `publish` with `packages: write` and `GITHUB_TOKEN`; the `deploy` job holds
  `DEPLOY_SSH_KEY`. Tags of popular actions have been force-pushed to malicious commits before, so a mutable tag
  is a direct path to the release credentials. Trivy is run only on `voyageiq-api:ci`; the web image is not
  scanned. The images published by `release.yml` are rebuilt, not the scanned artefacts.
- **Impact:** A compromised third-party action could push malicious images to GHCR or reach the production VM.
- **Recommended fix:** pin every action to a full commit SHA (with a comment naming the version) and enable
  Dependabot for `github-actions`. Scan the web image too. Promote the exact image digests that passed CI
  instead of rebuilding.

## PRI-010 — No rollback on a failed deploy smoke test; `:latest` overwritten from any branch
- **Severity:** Low · **Area:** CI/CD · **Status:** OPEN
- **Evidence:** `release.yml` deploy job: after `up -d`, the smoke test fails the job, but there is no step
  that redeploys the previous tag. `workflow_dispatch` can run from any branch and always pushes `…:latest`
  (`release.yml` "Push API/web image"). `docker-compose.prod.yml` defaults to `:latest`.
- **Impact:** A bad release stays live until someone acts. A manual run from a feature branch changes what a
  plain `docker compose pull` on the VM would deploy.
- **Recommended fix:** record the previous tag on the VM and roll back automatically if the smoke test fails.
  Push `:latest` only for `v*` tags, or restrict `workflow_dispatch` to `main`.

## PRI-011 — Anonymous route sets are stored by default
- **Severity:** Low · **Area:** Storage / abuse · **Status:** OPEN
- **Evidence (T-26):** `persist` defaults to true (`app/api/v1/schemas.py`, `CandidatesRequest.persist`).
  Each Shanghai→Rotterdam request grew the SQLite WAL by about 173 KB (210 KB → 729 KB for 3 requests). A repeat
  takes 7.8 s, so one client serialised on the gate can write about 1.9 GB/day. Retention is 72 h
  (`config.py:124`), giving a steady state of about 5.7 GB from a single client. The retention sweep works
  (T-31).
- **Impact:** Disk growth from anonymous traffic on a VM sized at "20+ GB disk".
- **Recommended fix:** default `persist` to false for anonymous callers (the UI can opt in when the user saves
  or evaluates). Add a per-IP quota or a global row cap. Consider a shorter retention.

## PRI-012 — Misleading candidate labels
- **Severity:** Low · **Area:** Routing / UX · **Status:** OPEN
- **Evidence (T-05):** Rotterdam→Hamburg returns rank 1 (`strategy: penalty:1`, 727 km) and rank 2
  (`strategy: shortest`, 994 km), and **both** are labelled "Shortest distance". The same happens for
  Mumbai→Alexandria with Suez blocked. `app/routing/engine.py:587` relabels rank 0 as "Shortest distance" but
  leaves the original `shortest` strategy's label on whichever rank it ends up in.
- **Recommended fix:** label non-rank-0 candidates from the `shortest` strategy as "Alternative" (or by what
  makes them different).

## PRI-013 — Caches stop accepting entries when full (no eviction)
- **Severity:** Low · **Area:** Backend · **Status:** OPEN
- **Evidence:** `app/routing/engine.py:214-215` (`if len(self._connector_cache) < 2000`) and `engine.py:186-187`
  (`_water_cache < 500_000`) never evict. Arbitrary points fill the connector cache with 2,000 junk entries (each
  key is a distinct 1e-4° point). After that, no new harbour connection is ever cached until restart, so
  legitimate repeat requests from non-catalogue harbours pay the cold cost (5–90 s, T-19/T-20) every time.
- **Recommended fix:** use an LRU (`functools.lru_cache` style or `cachetools.LRUCache`) bounded by entries and
  approximate bytes.

## PRI-014 — Early 413/429 responses have no security headers
- **Severity:** Low · **Area:** Backend / headers · **Status:** OPEN
- **Evidence:** `app/main.py` `request_context` returns `JSONResponse` for the fast-path 413 and for the
  general 429 *before* the `_SECURITY_HEADERS` loop, so those responses get only `X-Request-ID`/`Retry-After`.
  Through nginx the headers are added anyway; direct API exposure (other deployment options in DEPLOYMENT.md)
  would lack them.
- **Recommended fix:** apply the headers in a `finally`-style helper used by every response path.

## PRI-015 — Fetch follows redirects without re-checking HTTPS; unsigned manifest
- **Severity:** Low · **Area:** Data pipeline · **Status:** OPEN
- **Evidence:** `scripts/data_pipeline.py:55` `httpx.stream(..., follow_redirects=True)`. The HTTPS check
  (`:190`) applies only to the configured base URL. The remote manifest is downloaded without any hash and is
  the only source of the graph-pickle SHA-256 that guards `pickle.load` (`app/routing/global_graph.py:126-129`).
  Not exploited in testing (needs an HTTPS server that redirects); found by code reading.
- **Impact:** A redirect to `http://` would expose the manifest and pickle to an on-path attacker. Unpickling is
  code execution.
- **Recommended fix:** `follow_redirects=False`, or reject non-HTTPS redirect targets. Optionally pin the
  expected manifest SHA-256 in `.env`/release metadata, or sign it.

## PRI-016 — API docs on by default in production
- **Severity:** Low · **Area:** Security · **Status:** OPEN
- **Evidence:** `config.py:97` `enable_api_docs` defaults to True in all environments. T-15: `/docs` and
  `/openapi.json` return 200 in production mode. T-28: also through nginx (`nginx.conf.template` proxies
  `/docs|redoc|openapi.json`).
- **Recommended fix:** default to off in production, or accept it explicitly in SECURITY.md.

## PRI-017 — Retention sweep is untested
- **Severity:** Low · **Area:** Tests · **Status:** OPEN
- **Evidence:** `grep -rn "prune\|maintenance\|retention" tests/` → no match. A manual check (T-31) showed it
  works (4 → 0 rows at 0.01 h; 0 pruned at 72 h).
- **Recommended fix:** add a unit test, including the "referenced by a voyage version is kept" case.

## PRI-018 — Documentation claims contradicted by measurements
- **Severity:** Low · **Area:** Documentation · **Status:** OPEN
- **Evidence:**
  - OPERATIONS.md:34 "up to ~30 s for cold arbitrary fjord points" — measured 84.1 s and 90.3 s (T-20/T-21).
  - ARCHITECTURE.md:44 and SECURITY.md describe a 60 s budget as a bound — not enforced (PRI-002).
  - README.md:52 / DEPLOYMENT.md:11-13 memory — 5.46 GB measured (PRI-003).
  - DEPLOYMENT.md:99 "requests during the restart get 502" — observed 504 Gateway Time-out from nginx (T-32).
  - OPERATIONS.md:65-77 restore procedure — broken (PRI-004).
  - SECURITY.md "Trivy" row implies both images are scanned — only the API image is (PRI-009).
- **Recommended fix:** update after fixing the underlying issues. Keep the numbers tied to a reproducible
  command.

## PRI-019 — App code writable by the runtime user
- **Severity:** Low · **Area:** Container hardening · **Status:** OPEN
- **Evidence:** `Dockerfile` `COPY --chown=voyageiq:voyageiq app ./app` (also alembic, scripts). T-27 listing
  shows `/app/app` owned by `voyageiq`, the uid the server runs as.
- **Recommended fix:** copy code as root (read-only to uid 10001). Only `/data` and `/state` need to be writable.
  Consider `read_only: true` with a tmpfs for `/tmp` in compose.

---

# Round 3: front-end redesign

Scope: commits `c4e56c0`, `a809565`, `05584c9`, `4377c64` on top of `9011f63` (landing page `#/`, planner
`#/plan`, MapLibre GL JS 6 globe and maps, CSP/worker serving, third-party map hosts). Backend not re-reviewed.
Reviewed 2026-12-22 against the running compose stack (`voyageiq-web:local`, whose `index-BcmLf0ge.js` matches a
local `npm run build` of HEAD) and `vite preview` of the same build for phone/tablet widths. Evidence ids T-41…T-53
are in docs/PRODUCTION_TEST_RESULTS.md (Round 3 section). Earlier issues PRI-001…PRI-019 are unchanged by this round.

| ID | Severity | Area | Title | Status |
|---|---|---|---|---|
| PRI-101 | High | Landing / misleading visual | Coverage map draws the Los Angeles→Tokyo example route as a straight line across North America, the Atlantic, Africa and Asia | VERIFIED (b561c99, T-54) |
| PRI-102 | Medium | Planner UX | First "Calculate route" on desktop fits the route without the results panel, so most of the route (and the destination) sits under the panel | VERIFIED (b561c99, T-55) |
| PRI-103 | Medium | Licence / attribution | Map attribution is partly covered: by the "not for navigation" pill (desktop, tablet), by the map buttons (phone) and by the hero hint text (landing) | VERIFIED (b561c99, T-56); residual → PRI-108 |
| PRI-104 | Low | Landing / errors | When the API is unreachable the coverage map says "Loading the port catalogue…" forever | VERIFIED (b561c99, T-57) |
| PRI-105 | Low | Landing / performance, a11y | Coverage map is torn down and rebuilt when `/meta` arrives after `/ports`; its tooltips are hover-only (nothing on touch) | OPEN — rebuild part VERIFIED (b561c99, T-58); hover-only tooltips unchanged |
| PRI-106 | Low | Planner UX | Initial planner view ignores the left panel: at 820 px the globe is half hidden under it | OPEN |
| PRI-107 | Low | Privacy / deploy | Public deployment depends by default on third-party fair-use endpoints; every typed query of ≥3 characters (including catalogue port names) goes to photon.komoot.io | OPEN |
| PRI-108 | Low | Licence / attribution | Residual of PRI-103: the leading "Natural Earth" credit sits under the translucent left panel at 820 px and at 1200 px with the results panel open | OPEN |

---

## PRI-101 — Coverage map draws a trans-Pacific example route straight across three continents

- **Severity:** High (a public visitor sees a "route computed by this engine" crossing land on the page whose
  headline claim is land avoidance; one-line fix).
- **Location:** `frontend/src/landing/CoverageMap.tsx:46` (uses `r.coordinates` as-is).
- **Evidence (T-46):** in Chrome at `http://localhost:8080/#/`, section "Global connectivity", a cyan line runs
  horizontally at about 34°N from the left edge to the right edge of the map, through the USA, Morocco, Libya,
  Iran, Pakistan and China. The data explains it: in `frontend/src/data/showcase-routes.json`, route
  "Los Angeles / Long Beach → Tokyo / Yokohama" has a consecutive-point longitude jump of 359.8° (the other five
  routes ≤ 17.5°), i.e. it crosses the antimeridian. `HeroGlobe.tsx:16,122` passes coordinates through `unwrap()`;
  `CoverageMap.tsx` does not, so MapLibre draws the long way round a Mercator map.
- **Fix:** `coordinates: unwrap(r.coordinates)` at `CoverageMap.tsx:46` (import `unwrap` from
  `../components/maps/overlay`; the map uses `renderWorldCopies` by default so the unwrapped line renders
  continuously). Add a unit test asserting no |Δlon| > 180 in any feature handed to a map source.

## PRI-102 — First route fit ignores the results panel on desktop

- **Severity:** Medium.
- **Location:** `frontend/src/App.tsx:130-141` (`resultsVisible`, `padding`, `fitCandidates`) and `:169`.
- **Evidence (T-47):** viewport 1200×1201 (desktop layout, ≥1024 px). Rotterdam → Singapore, first calculation:
  the right "Route" panel opened, but the camera framed only Rotterdam→Gibraltar→West Africa; the Suez/Red Sea/
  Malacca part and the B marker were under the 392 px results panel (visible through its translucent glass).
  Cause: `computeCandidates` calls the `fitCandidates` closure created in the render before the click, when
  `loading` and `result` were null, so `resultsVisible` was false and `padding()` returned `right: 72` instead of
  `RIGHT_W + 72`.
- **Fix:** on desktop always include `RIGHT_W` in the fit padding when fitting results (the panel is about to
  open), or fit in a `useEffect` keyed on `result` after the panel has rendered; or read the current layout from a
  ref inside `padding()`.

## PRI-103 — Map attribution is partly hidden

- **Severity:** Medium (OpenStreetMap/ODbL, OpenFreeMap/OpenMapTiles and NASA GIBS attribution must stay visible;
  it is present on every map, but covered in places).
- **Locations:**
  - `frontend/src/App.tsx:677-680`: the `NoticePill` container is positioned `bottom-3` between `LEFT_W + 24` and
    `controlsRight + 56`, which ignores the ~380 px-wide compact attribution in the bottom-right corner.
  - `frontend/src/App.tsx:694` / `components/maps/MapControls.tsx`: on phones the right-hand button column ends at
    y = 287 while the attribution (lifted by `--viq-br-bottom`, `App.tsx:559`, `index.css:190-193`) spans y 216–260
    and x 10–380, under buttons at x 337–377.
  - `frontend/src/landing/Landing.tsx:149`: the "Lines are real routes… Drag to rotate" hint sits at `bottom-6
    right-8`, on top of the globe's attribution.
- **Evidence (T-44, T-48, T-49, T-50):** measured rectangles: desktop 1200 px: pill covers "Natural Earth | O…" of the
  attribution (screenshot zoom); tablet 820 px: pill 448–708 × 1137–1168 vs attribution 427–810 × 1146–1170;
  phone 390 px: as above; landing 1200 px: hint bottom 1177 vs attribution top 1167, text visibly overprinted.
- **Fix:** move the pill to bottom-left (inside the left-panel column, below the panel) or give it
  `bottom: 40px`; on phones offset the button column (or the attribution) so they do not share a band; move the
  hero hint to `bottom-14` or hide it while the attribution is expanded. Add a Playwright check that the
  `.maplibregl-ctrl-attrib` rect does not intersect any other visible element at 390/820/1280 px.

## PRI-104 — "Loading the port catalogue…" forever when the API is down

- **Severity:** Low.
- **Location:** `frontend/src/landing/Landing.tsx:356-360` (and `:249` "a set of" fallback text).
- **Evidence:** code reading: `CoverageSlot` shows the loading text whenever `ports` is empty; `useLiveFacts`
  sets `apiDown` on failure but `CoverageSlot` never receives it. (The hero badge does show "Routing engine
  unreachable right now", so the page is not silent overall.)
- **Fix:** pass `apiDown` into `CoverageSlot` and render "Port catalogue unavailable — the routing engine is not
  reachable" (or render the map with showcase routes only).

## PRI-105 — Coverage map rebuilt on late `/meta`; hover-only tooltips

- **Severity:** Low.
- **Location:** `frontend/src/landing/CoverageMap.tsx:92` (effect deps `[ports, passages]`), `:86-89`.
- **Evidence:** code reading: the effect creates the `maplibregl.Map`, so when `/meta` resolves after `/ports`
  the WebGL context and all tiles are discarded and recreated. Tooltips are bound to `mousemove` only, so on touch
  devices port/corridor names are unreachable.
- **Fix:** create the map once and `setData` on the `ports`/`corridors` sources (as `HeroGlobe.tsx:215-222` does);
  also bind `click` to the same popup.

## PRI-106 — Initial planner camera ignores the left panel

- **Severity:** Low.
- **Location:** `frontend/src/components/maps/MainMap.tsx:37-39` (center `[55, 20]`, no padding).
- **Evidence (T-49):** at 820×1180 (`vite preview`), the globe is centred in the full viewport and its western
  half is under the 380 px left panel.
- **Fix:** call `map.setPadding(padding())` once the map is ready (App already computes the padding for fits).

## PRI-107 — Third-party fair-use endpoints by default; all typed queries go to Photon

- **Severity:** Low (documented in docs/SECURITY.md:47-52 and docs/DEPLOYMENT.md:103-112).
- **Location:** `frontend/Dockerfile:12` (`VITE_GEOCODER_URL="https://photon.komoot.io"` default),
  `frontend/src/hooks/usePlaceSearch.ts:10-28`.
- **Evidence (T-45):** typing "Rotterdam" or "Singapore" in the planner showed "Searching…" and OSM place results
  alongside the catalogue match, i.e. the text was sent to photon.komoot.io although a catalogue port matched.
  Tiles/imagery go to tiles.openfreemap.org and gibs.earthdata.nasa.gov.
- **Fix:** for a public deployment either self-host Photon and tiles or make the public-instance default opt-in;
  skip the Photon request when the query exactly matches a catalogue port; state the third-party hosts in an
  in-app privacy note (About panel).

## PRI-108 — Residual of PRI-103: "Natural Earth" credit under the left panel

- **Severity:** Low (Natural Earth is public domain; the OpenStreetMap, OpenMapTiles and OpenFreeMap credits, the
  licence-relevant ones, are fully clear).
- **Location:** `frontend/src/App.tsx:558-560` (`--viq-br-right` offsets the attribution from the right only;
  nothing bounds its left edge against the 380 px left panel).
- **Evidence (T-56):** 1200 px with results open: attribution 335–718 px vs left panel 12–392 px; 820 px: 371–754 vs
  12–392. Zoomed screenshot: "Natural Earth" is dimmed behind the panel glass; the rest of the line is clear.
- **Fix:** on non-phone layouts bound the bottom-right control group, e.g.
  `max-width: calc(100% - var(--viq-br-right) - 404px)` on `.viq-planner .maplibregl-ctrl-bottom-right`, so the
  attribution wraps instead of sliding under the panel.

## Round 3 verification (fix commit b561c99)

Verified 2026-12-22 against the rebuilt stack at http://localhost:8080 (served entry `index-lDo7OtTT.js`, identical
to a local `npm run build` of b561c99) and `vite preview` of the same build. Details: T-54…T-58 in
docs/PRODUCTION_TEST_RESULTS.md.

| ID | Result | Evidence |
|---|---|---|
| PRI-101 | **VERIFIED** | Coverage map no longer draws a line across the continents; the LA→Tokyo line leaves the map edges over the Pacific. New regression test `src/__tests__/showcase.test.ts` passes. |
| PRI-102 | **VERIFIED** | First Rotterdam→Singapore calculation at 1200 px framed the whole route (A and B markers) between the two panels. |
| PRI-103 | **VERIFIED** (reported obstructions) | Pill no longer intersects the attribution (1200 px, 820 px); phone attribution 10–324 px is clear of the button column (x ≥ 337); hero hint 1110–1145 vs attribution 1167–1191. Residual left-panel overlap filed as PRI-108 (Low). |
| PRI-104 | **VERIFIED** | With `/api/` fetches failing, the coverage section says "The routing API cannot be reached right now…"; no "Loading…" text. |
| PRI-105 | **OPEN (partly fixed)** | Rebuild fixed: with `/meta` delayed 4 s the coverage map waited and created exactly one canvas. Tooltips are still `mousemove`-only (`CoverageMap.tsx:86-89` unchanged), so the touch part remains. |
| PRI-106, PRI-107 | OPEN | Not changed in b561c99; not re-tested. |
