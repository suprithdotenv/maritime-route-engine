# QA report: platform API

**Tested:** `25188f1`, branch `feature/platform-mvp`, 2027-01-02, after two earlier rounds on `13883fd` and `0abd503`.

**Verdict: PASS for a supervised pilot, with conditions. Not ready for unattended or commercial use.** No High finding is open.
Before the pilot, fix QA-21 and QA-26 or tell the operators: arrival times and delay alerts are wrong when the actual departure
differs from the one recorded. QA-28 should be fixed before monitoring is relied on for vessels without a wave limit. One
deployment and one rollback must be rehearsed on the real host.

## Scope and method

Black-box tests through nginx on the running Compose stack (regional dataset, live Open-Meteo, real ML models), direct calls to
the decision and monitoring functions, and the release workflow's shell steps run with fake `ssh`, `docker` and `git`. "Live"
means on the stack, "code" means the real functions were called, "simulated" means the workflow shell, "review" means read only.

## Open findings

| ID | Severity | Problem |
|---|---|---|
| QA-21 | Medium | False delay when the voyage is started in the app after the ship has sailed |
| QA-26 | Medium | Wrong arrival time when the ship leaves before the planned departure (regression) |
| QA-28 | Medium | A steadily rising sea is not re-alerted when the plan had no wave forecast |
| QA-22 | Low | Invalid Unicode in a field name still gives 500 |
| QA-27 | Low | A wave alert can be replaced by a wind alert and then closed while waves are unknown |
| QA-29 | Low | A delay alert cannot close while reports carry no speed |
| QA-30 | Low | Rollback corrupts `.env` if the web container did not exist |

**QA-21 · False delay after a late start.** `backend/platform_api/monitoring.py:211, 229, 269`
- Steps (live): departure 20 h ago, start the voyage now, report a position 0.4 h behind schedule, timed 5 h 58 min ago at 14 kn.
- Expected: about 0.4 h late. Actual: "6 hours later than planned" and an ETA alert. Time counts from the moment Start was pressed,
  although the report proves the ship was already under way. The case is normal when a sailing ship is added to the system.
  For a voyage started before the report, the age is now counted correctly (author's test).
- Fix: if a report shows the ship moving, count from `reported_at`, whatever the start time.

**QA-26 · Wrong arrival after an early departure.** `monitoring.py:229`
- Steps (live): planned departure in 40 h, voyage started, position 200 nm along the route at 14 kn, reported now.
- Expected: arrival 6 January 03:12. Actual: 7 January 19:10, because time starts at the planned departure. The forecast is read
  for the wrong hours too. The QA-20 fix caused this; starting up to two days early is allowed.
- Fix: wait for the planned departure only while the ship is near the origin or reports no usable speed.

**QA-28 · Rising sea without a new alert.** `monitoring.py:56-58, 161-166`
- Steps (code): no wave forecast in the plan, no vessel limit; checks with 3, 6, 8.9, 11.8 and 14.7 m.
- Expected: new alerts as the sea rises. Actual: one WARNING, still saying 6.0 m. Each check is compared with the previous one,
  so no step exceeds the stored magnitude. Plans beyond about 8 days have no wave forecast (KI-04). Risk alerts may still fire.
- Fix: keep the baseline of the open alert and measure later checks against it.

**QA-22 · 500 for invalid Unicode in a field name.** `common.py:53`
- Steps (live): `PATCH /me` with `{"\ud800":"\u0000"}`. The validator puts the key into its message and pydantic fails to encode it
  before the new handler runs. Fix: leave the key out of the message.

**QA-27 · Wave alert lost through a wind alert.** `monitoring.py:161-172`
- Steps (code), no vessel limit, plan 3 m and 8 m/s: waves 4.6 m (WARNING); waves unknown, wind 19 m/s; waves unknown, wind 8 m/s.
- The stronger wind replaces the alert together with its closing condition, so it closes although waves are still unknown. The DATA
  alert stays open. Fix: carry over the conditions of the replaced alert that were not yet observed as clear.

**QA-29 · Delay alert that cannot close.** `monitoring.py:119`
- Steps (live): an open delay alert, then a position 5 h ahead of schedule without a speed: still open. Speed is optional, and its
  absence does not stop the alert from being raised. One report with 3 kn or more closes it.
- Fix: derive the speed from the last two positions.

**QA-30 · Rollback with a missing image name.** `.github/workflows/release.yml`, rollback step
- Steps (simulated): the web container does not exist, the other three do. The empty name shifts the `printf` arguments and `.env` gets
  `VOYAGEIQ_WEB_IMAGE=PLATFORM` and two invalid lines. Fix: quote the values and give `PREV_WEB` a fallback like the other two.

Also, after a rollback to an image older than migration 0003, alerts it creates have no closing condition and stay open until the
voyage ends (review).

## Closed findings

| ID | Was | Status and evidence |
|---|---|---|
| QA-01 | Losing wave data closed wave alerts | FIXED. Stays open through total loss, repeated 50% coverage and 81% or 96% coverage; closes on known, calmer waves (code). Residual: QA-27 |
| QA-02, 19 | A silent or stopped ship closed its delay alert | FIXED. Stays open on a stale report and at 0 kn; closes on an on-time report with speed (live) |
| QA-03, 20 | False arrival before departure | FIXED. 409 more than two days early; no report, a 7 h old and a new berth report all give the planned ETA (live) |
| QA-04 | Password hashes in the log | FIXED. None found, nor addresses or tokens |
| QA-05 | 500 for NUL and extreme dates | FIXED. 400 (live). Residual: QA-22 |
| QA-06 | Wave limit skipped silently | FIXED. Unchecked share stated, confidence LOW without waves, wording corrected (live and code) |
| QA-07, 24 | Session survived a password change or sign-out | FIXED. 8 of 8 and 10 of 10 races ended it (live) |
| QA-08 | Anyone could lock an account | FIXED. The limit is per account and address (live). About 13 addresses can still reach the ceiling |
| QA-09 | Worsening alert swallowed | FIXED with a plan baseline or vessel limit (live and code). Residual: QA-28 |
| QA-10 | Vessel race gave 500 | FIXED. 150 racing calls and 300 mixed writes: no 5xx, no deadlock (live) |
| QA-11, 18 | Failed deployment not rolled back | FIXED (simulated). Residual: QA-30 |
| QA-12 | `resolvedAt` missing in the UI | FIXED (review) |
| QA-13 | Smoke test ignored platform and ML | FIXED. Public `/health` answers (live) |
| QA-14 | Older image failed on a newer schema | FIXED (SQLite) |
| QA-15 | Alerts stayed open after the voyage | FIXED (live) |
| QA-16 | Registration reveals accounts | ACCEPTED, KI-09 |
| QA-17 | Undocumented error codes | FIXED in the contract |
| QA-23 | Alerts without a baseline closed after one check | FIXED for waves and DATA (code) |
| QA-25 | A later `up -d` could start the failed release | FIXED. Tags are kept in `.env`, also without a trailing newline; other lines and file mode are preserved (simulated) |

Plans are pruned to about 21 per voyage (live), and an unreachable database gives 503 (code).

## What held up

- **Access:** no cross-account access in 15 calls, no mass assignment, five token forgeries refused, refresh reuse revokes the session,
  foreign origins get 403, and rotating forwarding headers does not avoid the address limit (live).
- **Sign-in timing:** 70 ms for known and 68 ms for unknown addresses (live).
- **Planning:** edits and deletes during planning store nothing, and no transaction is open during external calls (live).
- **Contract:** 14 response shapes matched the UI types apart from QA-12 (live, first round).
- **Author's suite:** 99 passed, 3 skipped (SQLite); lint clean.

## Not tested

- A real deployment, rollback, TLS or Caddy. CI was read, not run.
- Real outages or restarts of the engine, ML service, weather provider or database.
- The stack on the global dataset, including Panama, antimeridian routes and a level 4 area crossing.
- More than 10 parallel requests, thread-pool exhaustion, or monitoring over days.
- The UI in a browser, the author's suite on PostgreSQL, and vulnerability scans.
- Prediction accuracy: the models are trained on synthetic data and are not validated (KI-01).

## After this review (added by the development side, not re-verified by QA)
QA-21, 22, 26, 27, 28, 29 and 30 were fixed afterwards. Each has a regression test, except QA-30, whose rollback step was
simulated with a missing web image. The suite passes on SQLite, the authentication and voyage tests on PostgreSQL, and the
full-stack and browser flows were repeated. The verdict above still refers to `25188f1`.
