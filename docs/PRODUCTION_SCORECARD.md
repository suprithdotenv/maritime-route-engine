# VoyageIQ — Production Readiness Scorecard

Reviewer assessment, 2026-12-22, commit `29d1f32`. Evidence ids: T-xx in docs/PRODUCTION_TEST_RESULTS.md,
PRI-xxx in docs/PRODUCTION_ISSUES.md.

## Area scores (0–10)

| Area | Score | Justification |
|---|---|---|
| Routing correctness | 7 | No land crossings in 17 routes / 290k geodesic samples (T-06); zones respected (T-08); perf change has no semantic regression (T-07). But Rotterdam→Hamburg is 75 % over the great circle (PRI-006), common harbours are unconnectable (PRI-007), and labels mislead (PRI-012). |
| Backend robustness | 5 | Envelopes, body limits, gate, liveness/readiness and shutdown all work (T-13…T-18, T-23, T-24). However one client can starve everyone (PRI-001), the budget is not enforced (PRI-002), and memory reached 5.5 GB of 6 GB (PRI-003). |
| Security | 6 | Token write control, production config refusals, pickle verification, CSP and XFF handling all verified. Availability is the main asset and is easy to deny (PRI-001). Also a public default token in base compose (PRI-008) and actions on mutable tags (PRI-009). |
| Data pipeline | 8 | Manifest/SHA-256, verify-before-unpickle, HTTPS-only base, known names only, atomic all-or-nothing install (T-18, T-35). Gaps: redirects and unsigned manifest (PRI-015). |
| Frontend | 8 | Typecheck/lint/tests/build pass (T-10); robust client timeouts, retries and messages; CSP served. Mobile not verified (T-39). |
| Infrastructure / deploy | 6 | Non-root images without baked data build and run; prod compose config valid; graceful shutdown OK (T-27…T-29, T-24). But startup depends on object storage (PRI-005), base compose is unsafe to expose (PRI-008), and the Caddy path was not exercised (T-38). |
| CI/CD | 6 | Gated release (CI → publish → approval → deploy → smoke test); the CI smoke test reproduces locally (T-34). Never run on GitHub (T-37), mutable action tags (PRI-009), no rollback (PRI-010). |
| Observability / operations | 5 | JSON logs with request ids, reason codes, readiness with queue state. Restore procedure broken (PRI-004); retention untested (PRI-017); failed engine stays "healthy" (needs external monitor, documented). |
| Documentation | 6 | Thorough and mostly accurate; benchmark numbers reproduce (T-04). Several claims contradicted: cold latency, budget, memory, restore, 502 vs 504 (PRI-018). |
| Performance | 7 | Startup 4.6–5.1 s / 3.5 GB and route latencies match README (T-03, T-04). Tail latency is unbounded (90 s), and memory under adversarial input exceeds the claims (PRI-002, PRI-003). |

## Production readiness gates

| Gate | Result | Evidence |
|---|---|---|
| All automated tests pass (Python real-data + no-data, frontend, lint) | PASS | T-01, T-02, T-09, T-10 |
| Dependency audits clean | PASS | T-11 |
| No Critical issues open | PASS | — (none found) |
| No High issues open | **FAIL** | PRI-001, PRI-002 |
| Routes never cross land (independent check) | PASS | T-06, T-07 |
| Images build, run as non-root, contain no dataset or secrets | PASS | T-27 |
| Stack runs; health (liveness) and readiness behave correctly, incl. missing/corrupt data | PASS | T-18, T-28, T-32, T-34 |
| Abuse controls verified: rate limit, body limits, write access, config refusals, XFF via proxy | PASS | T-13, T-14, T-16, T-17, T-28 |
| Abuse controls verified: compute isolation between clients and bounded compute time | **FAIL** | T-20, T-21, T-22 (PRI-001, PRI-002) |
| Memory stays within container limit with documented headroom | **FAIL** | T-25 (PRI-003) |
| Graceful shutdown | PASS | T-24 |
| Data artifacts verified before use; fetch is atomic | PASS | T-18, T-35 |
| No secrets or datasets committed (tree + history) | PASS (regex scan) | T-36; gitleaks NOT VERIFIED (T-37) |
| Backup and restore procedure works as documented | **FAIL** | T-30 (PRI-004) |
| Service restarts without external dependencies when data is present | **FAIL** | T-33 (PRI-005) |
| Docs match reality | **FAIL** (minor) | PRI-018 |
| CI/CD workflows run green on GitHub | NOT VERIFIED | T-37 |
| Production overlay (Caddy/TLS, real client IPs) exercised | NOT VERIFIED | T-38 |
| Deployment reproducible from docs on a fresh VM | NOT VERIFIED | needs owner credentials |
| External public deployment performed | **NOT DONE** | T-40; needs the owner's VM, DNS, registry and GitHub secrets. Not a code-readiness blocker, but no public deployment exists. |

---

# Round 3: front-end redesign

Reviewer assessment, 2026-12-22, HEAD `4377c64`. Only the front-end area is re-scored; other areas keep their
Round 1 scores. Evidence: T-41…T-53, PRI-101…PRI-107.

| Area | Score | Justification |
|---|---|---|
| Frontend (overall) | 8 | Checks, tests and build pass (T-41, T-42); real API with surfaced errors (T-45, T-53); clean WebGL fallbacks (T-51); no overflow at 390/820/1200 px (T-49, T-50, T-44). Held back by the misleading coverage-map line (PRI-101) and obscured attribution (PRI-103). |
| Visual / UX | 7 | Polished landing and planner; first fit hides most of the route on desktop (PRI-102); initial planner view under the panel at tablet width (PRI-106); forever-loading text when API is down (PRI-104). |
| Maps / licensing | 6 | Attribution configured for every source and visible on all maps, but partly covered in the planner and the hero (PRI-103). |
| Frontend performance | 9 | MapLibre lazily loaded, entry 85 kB gzip, off-screen pause, reduced-motion respected (T-42). Minor: coverage map rebuilt on late `/meta` (PRI-105). |
| Frontend security / privacy | 8 | Tight CSP, escaped popups, no eval (T-43, T-52). Third-party fair-use endpoints by default and catalogue names also sent to Photon (PRI-107, documented). |

## Round 3 gates

| Gate | Result | Evidence |
|---|---|---|
| Typecheck, lint (no errors), unit tests, build | PASS | T-41, T-42 |
| Map library code-split and lazily loaded | PASS | T-42 |
| Landing works when WebGL is unavailable | PASS | T-51 |
| Planner calls the real API; errors surfaced | PASS | T-45, T-53 |
| No live-AIS claims | PASS | T-52 |
| No horizontal overflow at 390 / 820 / 1200 px | PASS | T-44, T-49, T-50 |
| CSP unchanged in strictness; no new XSS sinks | PASS | T-43, T-52 |
| Map attribution fully visible | **FAIL** | PRI-103 |
| No misleading visuals or claims on the landing page | **FAIL** | PRI-101 |
| No High issues open (front end) | **FAIL** | PRI-101 |
| Tested on real touch devices / Safari / Firefox | NOT VERIFIED | — |

## Round 3 re-check after b561c99

| Gate | Result | Evidence |
|---|---|---|
| Map attribution fully visible | PASS for licence-relevant credits (OSM / OpenMapTiles / OpenFreeMap / NASA); "Natural Earth" partly under the left panel (PRI-108, Low) | T-56 |
| No misleading visuals or claims on the landing page | PASS | T-54 |
| No High issues open (front end) | PASS | PRI-101 VERIFIED |
| First route fit shows the whole route (desktop) | PASS | T-55 |
| API-down state explained on the landing | PASS | T-57 |

Front-end scores after the fixes: Frontend (overall) 9, Visual / UX 8 (PRI-106 open), Maps / licensing 8
(PRI-108 Low), Frontend performance 9, Frontend security / privacy 8 (PRI-107). Open front-end issues: PRI-105
(touch tooltips), PRI-106, PRI-107, PRI-108, all Low. The overall verdict is unchanged: NOT PRODUCTION READY,
because of the open Round 1 backend Highs PRI-001 and PRI-002.
