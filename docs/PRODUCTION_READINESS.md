# Production readiness

**2027-01-02, branch `feature/platform-mvp`.** Ready for a supervised pilot once the items under "Before the first
deployment" are done. Not ready for commercial or unattended use. Findings and their state are in
[QA_REPORT.md](QA_REPORT.md), open issues in [KNOWN_ISSUES.md](KNOWN_ISSUES.md).

## Evidence

| Area | State | Evidence |
|---|---|---|
| Route engine | Tested | 94 unit tests; 115 tests on the global dataset |
| Platform API | Tested | 105 tests; authentication and voyage suites also on PostgreSQL, including races |
| ML service | Tested, **not validated** | 70 tests. Trained and evaluated on synthetic data only |
| Web UI | Tested | 41 tests, type check, lint. Full voyage flow clicked through in Chrome against the real services |
| Full stack | Tested on a regional dataset | `tests/e2e/platform_flow.py` with live weather |
| Images | Clean | CI blocks critical vulnerabilities; the platform and web images had no fixable high ones either |
| Database | Tested | Migrations upgrade existing data; backup and restore tried once by hand |
| Deployment and rollback | **Not run** | Workflow shell steps simulated only. No server exists yet |
| Load | **Not tested** | At most about 10 parallel requests against the platform |
| Outages | Partly | Engine not ready, missing weather, missing models and a lost database are covered by tests, not by real outages |

## Before the first deployment
1. Rebuild and publish the dataset: the engine refuses graphs older than 2.2.0 (KI-05).
2. Provide the server, domain, object storage and GitHub `production` environment ([DEPLOYMENT.md](DEPLOYMENT.md)).
3. Run the end-to-end test on that host with the global dataset (KI-10), then rehearse one rollback and one restore.
4. Choose a weather plan. Open-Meteo's free tier is non-commercial (KI-03).
5. Schedule database backups off the host and an external check of `/api/v1/health` and `/api/platform/v1/health`.

## Before commercial use
- Validate risk and fuel against noon reports from real voyages (KI-01).
- Connect a live security source, or have a named person review the reference areas regularly (KI-02).
- Add email verification and password reset (KI-09), and draft and canal limits (KI-08).
- Have a maritime professional and legal counsel review the limitations and the wording of recommendations.
