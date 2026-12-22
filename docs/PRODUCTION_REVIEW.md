# VoyageIQ — Independent Production Review

**Date:** 2026-12-22 · **Commit:** `29d1f32` (branch `feature/phase1-routing-foundation`, 18 commits ahead of
`main`) · **Reviewer:** Production Readiness Engineer (independent; did not write the code)

## Verdict: NOT PRODUCTION READY (for a public deployment)

There are two open **High** issues, both about availability, which SECURITY.md names as the main asset of an
anonymous public service. Both were reproduced against the production-mode server:

1. **PRI-001:** a single client IP with a single request held the one-per-process compute gate for 84 s. During
   that time every other user's route request (from other IPs) was turned away with `503 ENGINE_BUSY` after a
   30 s wait (T-21). The per-IP limit counts requests (30/min), not compute time, and the harbour-connector cache
   is defeated by moving a point by 1e-4°.
2. **PRI-002:** the 60 s compute budget is not a bound. Candidates ran 84–90 s (T-20/T-21), and
   `/routes/validate` has no budget checks at all (65.5 s, HTTP 200, T-22).

There are no Critical issues. Routing correctness held up well. Once PRI-001 and PRI-002 are fixed and
re-verified, I would expect to grade the system **CONDITIONALLY READY**. The conditions would be: fix or accept
PRI-003 (memory headroom), PRI-004 (restore), PRI-005 (storage-dependent startup) and PRI-008 (default token), and
run the workflows and the Caddy overlay once on real infrastructure.

**No public deployment has been performed.** That needs the owner's VM, DNS, GHCR and GitHub environment
secrets (T-40).

## Scope

Everything in `git log main..HEAD`: the FastAPI backend and routing engine (including the latest perf change in
`corridor_repair.py` / `spatial_index.py`), the data pipeline, the React frontend, both Dockerfiles, both compose
files, nginx/Caddy config, the entrypoint, the CI and release workflows, and the README and docs. The private
PDFs and `docs/VOYAGEIQ_COMPLETE_TECHNICAL_DOCUMENTATION.md` were out of scope and not opened.

## Method

All results come from commands run in this review (40 checks, see PRODUCTION_TEST_RESULTS.md):

- Full test suites with and without the dataset, ruff, frontend typecheck, lint, tests and build, pip-audit and
  npm audit.
- A production-mode API process on the real 1.2 GB dataset, used for route spot checks, abuse tests (rate limits,
  chunked bodies, token access, XFF, concurrency, cold harbours, huge validate requests), and startup with
  missing, corrupt or tampered artifacts and unsafe config.
- An **independent land check**: every returned route resampled along the geodesic at about 1 km (290k points),
  tested with the pre-change STRtree predicate and the exact segment test. The same run cross-checked the new
  `intersects_xy` point test against the old one.
- `scripts.benchmark` for latency and memory.
- Docker images built and the compose stack run: proxying, headers, restart, 16 parallel requests, backup and
  restore following OPERATIONS.md, the CI smoke test reproduced, and an object-storage outage simulated.
- A data fetch against a local HTTP server with a corrupt artifact, to test all-or-nothing install.

Not verified: GitHub-hosted CI, gitleaks and Trivy, the Caddy/TLS overlay with real client IPs, the mobile UI.

## Key strengths (verified)

- **Routes do not cross land.** I found 0 dry samples and 0 exact-test failures across 17 candidates, including
  canal, strait, Cape and inline-zone detours. Exclusion zones are respected, and inland points and endpoints
  inside zones fail with clear reason codes.
- **The perf change is semantically safe.** The old and new point tests gave identical answers on about 290k
  points. On review, the lazy-tile A* and the seam-union filter are equivalent to the previous logic.
- **Request hygiene is solid.** The 2 MiB limit holds even for chunked bodies. Errors use structured envelopes
  with request ids and no leaked internals. Request ids are sanitised, CORS is strict, the debug endpoint is off
  in production, and unsafe production config (open writes, `*` CORS, short or missing token) refuses to start.
- **Data integrity works.** The graph pickle is hashed before unpickling (a tampered byte gives
  `ARTIFACT_CORRUPT`). Fetch is HTTPS-only and installs all-or-nothing: a corrupt remote file left the target
  byte-identical. Readiness reports stable reason codes without paths.
- **Operations basics are in place.** Liveness is separate from readiness. Graceful shutdown finishes in-flight
  routes. Logs are JSON with request ids. Images run as non-root with no dataset baked in. The production compose
  file exposes only Caddy. Under 16 concurrent requests the GEOS gate turned excess load into `ENGINE_BUSY`
  without crashing.
- **The README performance claims reproduce:** startup 4.6 s / 3.55 GB, and route latencies within a few
  percent of the table.

## Key risks

| Risk | Issue | Why it matters publicly |
|---|---|---|
| One client starves all users | PRI-001 (High) | Trivial scripted DoS of the whole service |
| Unbounded computation time | PRI-002 (High) | Makes PRI-001 cheaper; tail latency is not bounded |
| Memory 5.5 GB of 6 GB limit | PRI-003 | OOM restart under adversarial input; docs understate it |
| Restore breaks writes | PRI-004 | Found only during an incident |
| Startup requires object storage | PRI-005 | Any restart during a storage outage means downtime |
| Short-route detours; unconnectable harbours | PRI-006, PRI-007 | Wrong ETA and fuel figures; "no route" for well-known ports |
| Public default admin token in base compose | PRI-008 | Exposed write access if base compose is run on a server |
| Mutable action tags with deploy/publish credentials | PRI-009 | Supply-chain path to GHCR and the VM |

Lower-severity items: PRI-010 … PRI-019 (no rollback, anonymous route-set storage, labels, cache eviction,
headers on early responses, fetch redirects, `/docs` on by default, untested retention, doc mismatches, writable
app code).

## What must change before re-review

1. PRI-001: per-client cost accounting or concurrency limit, plus a short sub-budget for cold harbour searches,
   and a test showing one client cannot starve another.
2. PRI-002: budget checks inside validation and refinement, and a work bound on `/routes/validate`, with tests
   asserting wall time ≤ budget + ε.
3. Then re-run T-20, T-21, T-22 and T-25. The reviewer will move the issues to VERIFIED only on that evidence.

---

# Round 3: front-end redesign

Review date 2026-12-22, HEAD `4377c64` (front-end commits `c4e56c0`, `a809565`, `05584c9`, `4377c64`). Scope:
landing page and planner UX, MapLibre 6 globe/maps and fallbacks, attribution, real-API integration, responsive
layout (390 / 820 / 1200 px), bundle splitting, CSP and XSS sinks, third-party data flows, public-deployment
blockers. Backend not re-reviewed; PRI-001…PRI-019 unchanged. Evidence: T-41…T-53 in
docs/PRODUCTION_TEST_RESULTS.md; issues PRI-101…PRI-107 in docs/PRODUCTION_ISSUES.md.

## Verdict for the front end: ready after one small fix; overall verdict unchanged (NOT PRODUCTION READY)

The redesign is solid engineering: typecheck, lint (0 errors), 14 unit tests and the build pass; MapLibre is
split into a lazily loaded chunk and the entry bundle carries none of it; the CSP is tight (`script-src 'self'`,
no eval, worker served same-origin with a JavaScript MIME type); every popup escapes its text; the planner talks
to the real API and surfaces engine errors with their codes; all three WebGL-failure paths degrade cleanly; no
horizontal overflow at phone, tablet or desktop width; nothing claims live AIS.

One High finding should be fixed before the landing page is public: the coverage map draws the Los Angeles→Tokyo
example route as a line straight across three continents (PRI-101, missing `unwrap()`, one line). Two Medium
findings are worth fixing in the same pass: the first route fit ignores the results panel on desktop (PRI-102),
and map attribution, a licence condition for OpenStreetMap/OpenFreeMap/NASA GIBS data, is partly covered by the
disclaimer pill, the phone map buttons and the hero hint (PRI-103). The rest are Low.

The overall public-deployment verdict stays NOT PRODUCTION READY because the Round 1 High backend issues
(PRI-001, PRI-002) are still open; nothing in this round changes them.

## Strengths verified (Round 3)

- Code splitting: entry 85 kB gzip without MapLibre; MapLibre 270 kB gzip loaded only when a map mounts; coverage
  map mounted only near the viewport; hero animation pauses off-screen / in hidden tabs and honours
  `prefers-reduced-motion` (T-42, code).
- Landing survives 3D failure: hero, coverage map and planner each show a specific message (T-51).
- Real data on the landing: graph size, water-polygon count, passages and port count come from the live API;
  showcase routes are engine output with the generation date shown (T-44).
- Security: CSP served as documented, no new unsafe sinks (T-43, T-52).

## Must fix before public launch (front end)

1. PRI-101: `unwrap()` the showcase coordinates in `CoverageMap.tsx:46`.
2. PRI-103: keep attribution unobstructed at all three widths.
3. PRI-102 (recommended): fit with the results panel accounted for.

## Deployment notes

Map tiles, imagery and place search depend by default on public fair-use services (OpenFreeMap, NASA GIBS,
photon.komoot.io). This is documented; for a public launch with real traffic, self-host Photon and tiles or
disable place search (PRI-107). Changing those hosts requires updating `CSP_CONNECT_SRC` at runtime (documented).

## Round 3 re-check (b561c99)

PRI-101, PRI-102, PRI-103 and PRI-104 are VERIFIED. PRI-105 is partly fixed: the rebuild is gone, but the tooltips
are still hover-only. One Low residual of PRI-103 is filed as PRI-108. With no High front-end issue open, the front
end is ready for a public launch. The overall verdict stays NOT PRODUCTION READY because of PRI-001 and PRI-002.
