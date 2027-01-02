<p align="center">
  <img src="docs/voyageiq-banner.png" alt="VoyageIQ — Maritime Routing Engine" width="600" />
</p>

<p align="center">
  <em>Land-safe sea routes with alternatives, exclusion zones and passage awareness</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/python-3.12-blue?logo=python&logoColor=white" alt="Python 3.12" />
  <img src="https://img.shields.io/badge/FastAPI-0.168-009688?logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/MapLibre_GL-6-396CB2?logo=maplibre&logoColor=white" alt="MapLibre GL" />
</p>

> **Decision support only — not for navigation.** VoyageIQ is not certified navigation software (not ECDIS,
> not IHO S-57/S-101 charts). It does not know water depth, vessel draft or air draft, tides, weather routing,
> traffic separation schemes or canal booking. Never use it as the sole basis for navigating a vessel.

## What it does

VoyageIQ computes sea routes between any two coastal or open-water points and proves each one stays on water:
every segment of every returned route is checked exactly against the 53,324 OpenStreetMap water polygons
(1.2 GB). It returns up to three meaningfully different alternatives (for example via Suez vs. around the Cape),
honours exclusion zones (polygons or circles, optionally time-bounded), mandatory waypoints, and re-routing
from a position at sea, and reports which passages (Suez, Bab-el-Mandeb, Hormuz, Malacca, Gibraltar,
Dover) a route uses.

- **Routing:** A\* on a precomputed global ocean graph (3,141 nodes, 10,853 edges) with curated passage
  corridors, exact water validation, corridor refinement and harbour connectors.
- **Web UI:** React 19 + MapLibre GL JS. A landing page with an interactive 3D globe of routes computed by
  the engine, and a map-first planner (`#/plan`): place and coordinate search, route summary with distance,
  calculation time and chokepoints, alternatives, exclusion zones and vessels kept in your browser, ETA and
  reroute, a clearly labelled voyage simulation (not live AIS), port view, and a bottom-sheet layout on phones.
  Map data needs no API key (see [Map data and third-party services](docs/DEPLOYMENT.md#map-data-and-third-party-services)).
- **Operations workspace** (`#/ops`, signed in): vessels and voyages, route options ranked by safety, fuel, time and
  cost with the reasons stated, forecast and risk along each segment, and hourly monitoring with alerts. Risk and fuel
  come from models trained on **synthetic data**; they are not validated against real voyages. Security areas are
  curated reference data, not a live feed.
- **API:** versioned REST API (`/api/v1`) with consistent error envelopes, request ids, rate limits and
  liveness/readiness endpoints — see [docs/API.md](docs/API.md).

Known limitations: the Panama Canal is routed by distance only (no lock times, size limits, booking or tolls); inner harbours behind channels narrower than ~200 m (e.g. central Stockholm) cannot be connected —
place the point further out. Full list in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#limitations).

## Measured performance

Real dataset, one process, this repository's benchmark (`python -m scripts.benchmark`, refinement level 1,
up to 3 alternatives), first (cold) request:

| Route | Time | Shortest distance |
|---|---|---|
| Port Said → Suez | 0.2 s | 158 km |
| Rotterdam → Hamburg | 0.8 s | 530 km |
| Mumbai → Alexandria (Suez) | 1.4 s | 6,978 km |
| New York → Piraeus | 2.1 s | 8,848 km |
| Shanghai → Rotterdam | 4.4 s | 22,126 km |

Arbitrary coastal points not in the port catalogue need a one-time harbour search: 1–13 s measured
(Oslo 12 s, Vancouver 4 s), capped at 30 s per point. Startup 4.5 s, ~3.5 GB RSS when ready, peak 4.5 GB
in the benchmark and 5.2 GB in a 96-request mixed soak (a watchdog resets GEOS indexes above 5 GB). Details in
[docs/PRODUCTION_TEST_RESULTS.md](docs/PRODUCTION_TEST_RESULTS.md).

## Quick start (local development)

Requirements: Python 3.12, Node.js 22, ~6 GB free RAM, ~3 GB disk.

```bash
git clone https://github.com/suprithdotenv/maritime-route-engine.git
cd maritime-route-engine
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt

# Dataset: either install a published build (fast) ...
VOYAGEIQ_DATA_BASE_URL=https://<your-bucket>/voyageiq/<dataset-version> python -m scripts.data_pipeline fetch
# ... or build it from the OSM source (large download; see docs/DATA_PIPELINE.md for time and memory)
python -m scripts.data_pipeline download-source && python -m scripts.data_pipeline build

uvicorn app.main:app --reload --port 8000        # API on http://localhost:8000 (docs at /docs in development)
cd frontend && npm ci && npm run dev             # UI on http://localhost:5173 (proxies /api)
```

Platform API and ML service: see [backend/README.md](backend/README.md) and [ml-service/README.md](ml-service/README.md).

Tests: `pytest tests/unit` (fast, synthetic geometry, no dataset) · `pytest tests` (adds real-data suites,
skipped without the dataset) · `cd frontend && npm run typecheck && npm run lint && npm test`.

## Production

Five containers (web UI, platform API, PostgreSQL, ML service, route engine), plus Caddy for TLS, on one 8 GB VM; the dataset is downloaded from object storage
on first start and verified by SHA-256. Writes to shared records require an operator token.

```bash
cp .env.example .env                            # set PLATFORM_JWT_SECRET and PLATFORM_DB_PASSWORD
docker compose up --build                       # production mode locally, UI on http://localhost:8080
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d   # on a server, see DEPLOYMENT
```

| Document | Contents |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Hosting evaluation and costs, step-by-step deployment, CI/CD secrets |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Health, logs, scaling, dataset updates, backup and recovery, runbooks |
| [docs/DATA_PIPELINE.md](docs/DATA_PIPELINE.md) | Building, publishing, fetching and verifying the dataset |
| [docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md) | The whole platform: services, planning pipeline, failure behaviour |
| [docs/API_CONTRACTS.md](docs/API_CONTRACTS.md) | Platform, engine and ML contracts |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Route engine: components, request flow, concurrency model, limitations |
| [docs/API.md](docs/API.md) | Endpoints, errors, limits |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model, controls, reporting |
| [docs/PRODUCTION_READINESS_AUDIT.md](docs/PRODUCTION_READINESS_AUDIT.md) | Findings and fixes |

## Data and attribution

Water polygons and map tiles © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available
under the Open Database License (water polygons via [osmdata.openstreetmap.de](https://osmdata.openstreetmap.de/data/water-polygons.html)).
Optional weather data from Open-Meteo is disabled by default; see [docs/providers.md](docs/providers.md) for its
licence terms.

## Contributing

Branch from `main`, keep `pytest tests`, `ruff check` and the frontend checks green (CI runs them on every pull
request), and never commit `data/`, `.env` files or generated artifacts.
