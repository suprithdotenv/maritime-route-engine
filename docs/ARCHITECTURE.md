# Architecture

## Deployment view

```
Browser ──HTTPS──▶ Caddy (TLS, HSTS) ──▶ nginx "web" (static UI, /api proxy) ──▶ uvicorn "api" (1 worker)
                    :443                   :8080, 128 MB                           :8000, ~4.5 GB
                                                                                    │  /data  (artifacts volume, 1.2 GB)
                                                                                    │  /state (SQLite volume)
                                                    object storage (HTTPS) ◀──fetch─┘  on first start / version change
```

- **web** (`frontend/Dockerfile`): React 19 + TypeScript + Vite build served by unprivileged nginx. Same origin
  as the API, so no CORS is needed. Proxies `/api`, `/docs`, `/openapi.json` with a 180 s read timeout and a
  2 MiB body cap; trusts `X-Forwarded-For` only from Caddy's fixed address.
- **api** (`Dockerfile`): FastAPI on uvicorn, one worker process, non-root. Loads the water polygons and graph
  once, then serves routes from memory. SQLite (WAL) in `/state` holds shared zones, vessels, voyages and
  route sets.
- **Caddy**: automatic Let's Encrypt certificates; the only container with public ports.

## Backend components

| Module | Role |
|---|---|
| `app/main.py` | App factory: config validation, logging, lifespan (migrations, background preload, housekeeping), middleware (request id, body limit, API rate limit, security headers, access log) |
| `app/core/config.py` | All settings from environment; `problems()` blocks unsafe production startup |
| `app/core/concurrency.py` | `ComputeGate` (one computation at a time, bounded queue) and `ComputeBudget` (cooperative deadline) |
| `app/core/ratelimit.py`, `security.py` | Sliding-window per-IP limiters; write-access control |
| `app/geo/data_loader.py` | Streams the GeoParquet into Shapely geometries (3.5 GB instead of 7 GB) and validates it |
| `app/geo/artifacts.py` | Manifest format, SHA-256 verification |
| `app/geo/spatial_index.py` | STRtree over prepared polygons; vectorised point tests; exact segment coverage |
| `app/routing/global_graph.py` | Ocean graph (3.5° lattice + passage corridors), cached pickle with version/fingerprint checks |
| `app/routing/engine.py` | Snapping, harbour connectors, A* legs, alternatives (passage avoidance, penalties), refinement, final exact validation, reroute |
| `app/routing/corridor_repair.py` | Lazy raster water-path search for corridors and harbour connectors |
| `app/routing/constraints.py` | Exclusion zones (saved + inline), time windows |
| `app/api/v1/*` | Versioned REST API and schemas; `app/api/routes.py` legacy MVP API |
| `alembic/` | Database migrations (run automatically at startup) |
| `scripts/data_pipeline.py` | Offline dataset build/publish/fetch/verify |

## Route request flow

1. Middleware: request id, body-size limit, per-IP API limit; endpoint dependency: per-IP route limit; engine
   readiness check.
2. `ComputeGate.slot()` admits the request (or `503 ENGINE_BUSY`), `ComputeBudget` starts (60 s).
3. Snap origin/destination/waypoints to water; connect each to the graph — straight connectors if they pass the
   exact water test, else a precomputed or freshly searched raster water path.
4. A* per leg on a per-request copy of the graph with zone-blocked edges removed.
5. Alternatives: re-run with each used passage avoided, then edge-penalty iterations for corridor
   diversity (at most 1.5× the shortest distance); near-duplicates are rejected (`NOT_DISTINCT`). Skipped (with a warning) when less than half the budget remains.
6. Refinement and final validation: every segment of every candidate is checked exactly against the water
   polygons and zones; failing candidates are repaired or dropped — the API never returns a land-crossing route.
7. Optionally persist the route set (SQLite), return JSON.

## Concurrency model and scaling

GEOS prepared geometries are not thread-safe: concurrent predicate calls on the shared polygons crashed the
process (PRA-001). All computations therefore run **one at a time per process**, behind the gate; FastAPI's
thread pool keeps serving reads, liveness and health while a route computes. Throughput is roughly
`1 / route time` per process (0.1–9 s per route for catalogue ports).

To scale: run more **processes**, each with its own copy of the data (~4.5 GB each) — more replicas behind the
proxy, not more uvicorn workers on one small host. With several replicas, move the database to PostgreSQL
(`VOYAGEIQ_DATABASE_URL`) and keep the per-IP limits in mind (they are per process). For one public
demo-scale instance a single process is the right size.

## Frontend

`frontend/src`: `Root.tsx` (hash routing: `#/` landing, `#/plan` planner; the planner is lazy-loaded behind an
error boundary), `landing/` (landing page; the 3D globe and coverage map are separate lazy chunks, mounted only
when visible, with static fallbacks when WebGL is unavailable or the map fails), `App.tsx` (planner state and
orchestration), `components/maps` (MapLibre GL JS: `style.ts` dark chart / relief-imagery style,
`overlay.ts` GeoJSON layer helpers, `layers.tsx` routes, ports, zones, markers; globe and flat projections),
`components/panels` (directions, alternatives, route summary, zones, vessels, port view), `hooks/useZones.ts`, `useVessels.ts` (shared records
read-only + the user's own records in `localStorage`, sent inline), `services/api.ts` (timeouts, retries,
error mapping), `services/geocode.ts` (place search, coordinate parsing), `lib/geo.ts` (antimeridian
handling). Build-time configuration only: `VITE_API_BASE_URL` (empty = same origin), `VITE_GEOCODER_URL`
(place search; empty disables), `VITE_TILES_URL` / `VITE_GLYPHS_URL` (self-hosted tiles), `VITE_MAPILLARY_TOKEN`
(optional). MapLibre runs its tile decoding in a Web Worker shipped as a hashed same-origin `.mjs` asset.
The landing page's example routes (`src/data/showcase-routes.json`) are real engine output, regenerated with
`scripts/showcase_routes.py` against a running API.

## Limitations

VoyageIQ is a decision-support and research tool. It is **not** navigation software and must not be used to
navigate a vessel.

- No bathymetry: depth, under-keel clearance, vessel draft and air draft (bridges) are not considered.
- No tides, currents, weather or sea-state routing (an optional weather lookup along a finished route exists
  but does not change the route).
- No traffic separation schemes, pilotage, ports' approach channels, canal transit rules, convoys or
  bookings; no piracy, sanctions or ECA zones except those a user draws.
- The Panama Canal is routed through a channel built from the OSM centreline
  ([details](PANAMA_CANAL_ROUTING_INVESTIGATION.md)); lock transit time, vessel size limits, booking and tolls are not
  modelled. Other canals and narrow straits are usable only where the OSM water polygons connect them
  (the Bosporus and Dardanelles do; tested Istanbul→Odesa).
- Harbours behind channels narrower than the finest raster step (~0.004°, roughly 200–450 m) cannot be
  connected (`PORT_NOT_CONNECTABLE`), e.g. central Stockholm; move the point to the outer archipelago.
- The global lattice is coarse (3.5°); routes are shortest within that graph plus refinement, not
  globally optimal great-circle tracks. Distances are geodesic (WGS-84).
- Accuracy is bounded by the OpenStreetMap coastline (refreshed upstream daily; VoyageIQ uses the version in
  its dataset manifest).
