# Status and handoff

**Branch:** `feature/platform-mvp` · **Updated:** 2027-01-02

| Role | State |
|---|---|
| CTO | Stack integrated and running end to end; CI covers every service |
| Backend | FastAPI platform API complete for the MVP |
| ML | Models and service complete; real validation blocked on voyage data (KI-01) |
| Frontend | Operations workspace complete for the MVP |
| QA | See the verdict in `QA_REPORT.md` |

**Next:** the steps in `PRODUCTION_READINESS.md`, then E-16 to E-18 in `ENGINEERING_ROADMAP.md`.

## Commit log
Everything below is pushed.

| Commit | Message |
|---|---|
| c45a8d0 | feat(routes): route through the Panama Canal using the OSM navigation centreline |
| 9a00a74 | feat(weather): add wind gusts and visibility to route conditions |
| 453dd7d | docs: define service contracts, decisions and product strategy for the platform |
| d7a92ac | fix(docker): move the web image to a patched nginx and install OS security updates |
| a67b825 | feat(ml): add risk and fuel prediction service with reproducible training and evaluation |
| 90fd57a | feat(frontend): operations workspace for planning, comparing and monitoring voyages |
| bc17085 | feat(backend): add FastAPI platform API for accounts, voyages, explained plans and monitoring |
| c6def31 | feat(deploy): run the platform API, its database and the ML service in Compose |
| 1c6a71a | ci: test, scan and publish the platform API |
| 13883fd | test(e2e): check the whole voyage flow against a running stack |
| a8e00f4 | fix(frontend): stop the workspace scrolling into a blank area and correct the draft hint |
| 36f41f3 | fix(backend): state that draft and beam are not checked, and clarify forecast alerts |
| 29c7f54 | fix(backend): keep alerts open when data is missing, close session and lockout gaps, harden input handling |
| 049352a | feat(frontend): show resolved alerts and wave forecast coverage |
| 0abd503 | ci(release): roll back partial deployments and smoke-test the platform and ML services |
| b6ae437 | fix(backend): close an alert only on its own stored condition and time arrivals from the position report |
| 25188f1 | ci(release): keep the running image tags in the server's .env |
| f06eaed | fix(backend): time arrivals from the real departure and keep alert baselines and conditions |
| 879957f | fix(release): handle a missing web image in the rollback |
