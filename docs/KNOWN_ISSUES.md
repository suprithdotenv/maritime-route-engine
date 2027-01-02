# Known issues

| ID | Severity | Issue | State |
|---|---|---|---|
| KI-01 | High | Risk and fuel models are trained on synthetic data and are not validated against real voyages | Blocked: needs noon reports or sensor data from a pilot |
| KI-02 | High | No live security feed. NGA's broadcast-warning API returned HTTP 503 on 2027-01-02; the platform shows dated, approximate reference areas | Blocked externally; adapter off by default |
| KI-03 | Medium | Open-Meteo's free tier is non-commercial and is disabled by default | Needs a paid plan before commercial use |
| KI-04 | Medium | Marine forecasts cover about 8 days and wind about 16; later parts of long voyages have no weather | By design shown as unavailable; monitoring fills it in as the voyage advances |
| KI-05 | Medium | Graph algorithm 2.2.0 (Panama) makes existing graph caches stale; the dataset must be rebuilt before deploying the new engine image | Open: deployment step |
| KI-06 | Low | The route lattice is coarse (3.5°), so distances run above the practical shortest track on some ocean legs | Open |
| KI-07 | Low | `shapely.ops.transform` is deprecated upstream (`app/geo/inland_waterways.py`) | Open |
