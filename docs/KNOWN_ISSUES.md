# Known issues

| ID | Severity | Issue | State |
|---|---|---|---|
| KI-01 | High | Risk and fuel models are trained on synthetic data and are not validated against real voyages | Blocked: needs noon reports or sensor data from a pilot |
| KI-02 | High | No live security feed. NGA's broadcast-warning API returned HTTP 503 on 2027-01-02; the platform shows dated, approximate reference areas | Blocked externally |
| KI-03 | Medium | Open-Meteo's free tier is non-commercial and is disabled by default | Needs a paid plan before commercial use |
| KI-04 | Medium | Marine forecasts cover about 8 days and wind about 16; later parts of long voyages have no weather | By design shown as unavailable; monitoring fills it in as the voyage advances |
| KI-05 | Medium | Graph algorithm 2.2.0 (Panama) makes existing graph caches stale; the dataset must be rebuilt before deploying the new engine image | Open: deployment step |
| KI-06 | Low | The route lattice is coarse (3.5°), so distances run above the practical shortest track on some ocean legs | Open |
| KI-07 | Low | `shapely.ops.transform` is deprecated upstream (`app/geo/inland_waterways.py`) | Open |
| KI-08 | Medium | A vessel's draft, beam and air draft are not checked against canal, strait or depth limits | Open: stated in every plan and in the vessel form |
| KI-09 | Medium | Addresses are not verified and there is no password reset by email; registration reveals whether an address has an account (QA-16) | Needs a mail provider |
| KI-10 | Medium | The full-stack test ran on a regional cut of the dataset (Europe, Africa, Indian Ocean) because of memory on the test machine. The engine alone was tested on the global dataset | Repeat on the 8 GB target host |
| KI-11 | Low | Platform rate limits and calculation slots are in memory: one process only, reset by a restart | Accepted for the MVP |
