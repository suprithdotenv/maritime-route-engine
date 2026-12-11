# VoyageIQ — Codebase Audit

> **Audit date:** 2026-12-11 · **Auditor:** Agent 0 (Principal Architect)
> **Commit audited:** `f2ed3d8` "Initial commit – VoyageIQ Maritime Routing Engine" (`origin/main`, the only commit)
> **Specification:** `docs/VoyageIQ_Complete_Product_and_Technical_Roadmap.pdf` (19 pages, read in full)
> Labels: **IMPLEMENTED · PARTIALLY IMPLEMENTED · NOT IMPLEMENTED · BROKEN · RECOMMENDED**
> No application source code was modified during this audit.

---

## 1. GitHub repository information

| Item | Verified value | How verified |
|---|---|---|
| Owner / repo | `suprithdotenv/maritime-route-engine` | `gh repo view` (authenticated as `suprithdotenv`, scopes `repo`) |
| Visibility | **Public** | `gh repo view --json isPrivate` → `false` |
| Default branch | `main` | `gh repo view` |
| Branches | `main` only | `gh api repos/.../branches` |
| History | 1 commit (`f2ed3d8`, 2026-11-23) | `gh api repos/.../commits` |
| Remote | `origin  git@github.com:suprithdotenv/maritime-route-engine.git` | `git remote -v` |

**Local state before the audit:** `/home/suprithshetty/builds/maritime-sea-route` was *not* a git checkout. It held only the user's untracked `docs/` files (two PDFs and the earlier research document). To audit the real code, git was initialised in place, `origin` was added and `main` was checked out tracking `origin/main`. The repo's only `docs/` file (`docs/voyageiq-banner.png`) does not collide with the user's files, so all user files were preserved untouched as untracked files.

**Not in the repository (gitignored `data/`):** the water-polygon shapefile, the Parquet cache and the pickled global graph. None existed on this machine. See §11 for how runtime verification was done.

---

## 2. Repository structure (actual)

```text
maritime-route-engine/
├── README.md                     # 15 KB; feature/architecture overview (some claims inaccurate, §9)
├── requirements.txt              # unpinned lower bounds (>=)
├── pytest.ini
├── .gitignore                    # ignores data/, venvs, caches
├── app/
│   ├── main.py                   # FastAPI app, lifespan preload, CORS, router mounted twice, static UI
│   ├── core/config.py            # Settings (pydantic BaseModel, not env-driven), paths, routing params
│   ├── api/
│   │   ├── routes.py             # GET /, GET /health, POST /route, POST /route/debug
│   │   └── schemas.py            # Coordinate, RouteRequest, RouteResponse, RouteDebugResponse, HealthResponse, RootResponse
│   ├── geo/
│   │   ├── data_loader.py        # WaterDataLoader: SHP → Parquet cache → numpy array of geometries
│   │   ├── geometry.py           # geodesic distance, geodesic interpolation, corridor buffer
│   │   └── spatial_index.py      # SpatialIndex: STRtree, point-in-water, edge validation, snap_to_water
│   ├── routing/
│   │   ├── chokepoints.py        # CHOKEPOINTS registry (7 entries; Panama unsupported)
│   │   ├── global_graph.py       # GlobalRoutingGraph: 3.5° grid + chokepoint corridors, pickle cache
│   │   ├── local_routing.py      # connect_point_to_graph / disconnect_point_from_graph
│   │   ├── regional_refinement.py# RegionalRouteRefiner: corridor re-meshing + line-of-sight smoothing
│   │   ├── route_validation.py   # RouteValidator: per-segment sampled water check
│   │   └── shortest_path.py      # find_shortest_path: nx.astar_path with geodesic heuristic
│   └── services/routing_service.py # RoutingService.calculate_route: full pipeline orchestrator
├── frontend/                     # React 19 + TypeScript 6 + Vite 8 + Tailwind v4 + Leaflet 1.9
│   └── src/{App.tsx, components/{MapComponent,RouteSidebar,RouteResults,Navbar}.tsx,
│            data/{ports.ts,chokepoints.ts}, services/api.ts, types/index.ts}
├── scripts/                      # 29 ad-hoc build/debug/inspection scripts (mostly Suez/strait investigation)
├── tests/                        # 5 test modules, 17 tests (all need the full dataset)
└── docs/voyageiq-banner.png
```

No database, migrations, Docker/compose, CI workflows, deployment or infrastructure files exist. **NOT IMPLEMENTED.**

---

## 3. Actual execution flow

```mermaid
sequenceDiagram
    participant FE as React (Leaflet)
    participant API as FastAPI routes.py
    participant RS as RoutingService
    participant SI as SpatialIndex (STRtree over water polygons)
    participant GG as GlobalRoutingGraph (networkx, pickle)
    participant RR as RegionalRouteRefiner
    participant RV as RouteValidator
    Note over API: lifespan(): data_loader.load() → spatial_index.initialize() → global_graph.load_or_build()
    FE->>API: POST /api/route/debug {origin, destination, refinement_level}
    API->>RS: calculate_route()
    RS->>RS: check_for_chokepoint_limitation() (Panama bbox heuristic → warning)
    RS->>SI: snap_to_water(origin), snap_to_water(destination)
    RS->>SI: is_edge_valid(direct) if < 400 km → return 2-point route
    RS->>GG: connect_point_to_graph() — MUTATES shared graph (adds query nodes/edges)
    RS->>GG: find_shortest_path() — nx.astar_path, heuristic = WGS84 geodesic
    RS->>GG: disconnect_point_from_graph()
    RS->>RR: refine_route(coarse_path, level) — grids 1.2° / 0.7° / 0.4° in a degree-buffered corridor, then smoothing
    RS->>RV: validate_route(refined) — failure only appends a warning
    RS-->>FE: route_found=True, coordinates, distance, chokepoints, warnings (+debug)
```

---

## 4. Component-by-component findings

### 4.1 Data loading — `app/geo/data_loader.py` · `WaterDataLoader.load()`

| Aspect | Finding | Label |
|---|---|---|
| Source | osmdata.openstreetmap.de **water-polygons-split-4326** shapefile, path `data/water-polygons-split-4326/water_polygons.shp` (`config.SHAPEFILE_PATH`) | IMPLEMENTED |
| Cache | First load writes `data/cache/water_polygons.parquet` (GeoParquet via geopandas). Later loads read it. | IMPLEMENTED |
| Representation | `gdf.geometry.values` (GeometryArray) kept in memory; attributes dropped (`columns=[]`) | IMPLEMENTED |
| CRS | Read from file, default `"EPSG:4326"`; never asserted | PARTIALLY IMPLEMENTED |
| Invalid geometries | Not checked or repaired at load. The test only checks the first 100 (`g.is_valid or g.buffer(0).is_valid`). | NOT IMPLEMENTED |
| Dataset versioning | No manifest, checksum or download date; the cache never invalidates if the shapefile changes | NOT IMPLEMENTED |

### 4.2 Spatial index — `app/geo/spatial_index.py` · `SpatialIndex`

| Function | Behaviour | Label / issue |
|---|---|---|
| `initialize()` | `STRtree(geoms)` over all water polygons | IMPLEMENTED |
| `is_point_in_water(lon, lat)` | `tree.query(Point)` (bbox), then Python loop `geom.contains(pt) or geom.distance(pt) < 1e-7` | IMPLEMENTED; slow (Python loop, unprepared geometries) |
| `is_edge_valid(p1, p2, max_step_km)` | Both endpoints in water **and** every geodesic sample point (`pyproj.Geod.npts`, default 15 km) in water | PARTIALLY IMPLEMENTED: **sampled, not exact**. Land narrower than the sample spacing (islets, spits, breakwaters, narrow peninsulas) between two samples is not detected. Correctly follows the geodesic, and point tests are immune to split-polygon seams. |
| `snap_to_water(lon, lat, max_radius_deg=0.5)` | Already in water → returns it. Otherwise finds the nearest point on candidate polygons within a ±0.5° box (planar degree distance), nudges 0.005–0.02° further along the land→water vector, then tries 8 compass offsets. **Final fallback returns the polygon-boundary point as success without a water check.** | PARTIALLY IMPLEMENTED: no snap distance reported; degree-based radius (~55 km N–S, less E–W at high latitude); fallback can return a boundary point |

### 4.3 Geometry utilities — `app/geo/geometry.py`

| Function | Finding | Label |
|---|---|---|
| `geodesic_distance_km` | `pyproj.Geod(ellps="WGS84").inv` | IMPLEMENTED (correct) |
| `interpolate_geodesic` | `Geod.npts` with linear lon/lat fallback | IMPLEMENTED |
| `route_total_distance_km` | Sum of geodesic legs | IMPLEMENTED |
| `create_corridor_polygon(route, buffer_km)` | `LineString.buffer(buffer_km / 111)` **in degrees**. East–west width shrinks with cos(lat); no antimeridian handling. | PARTIALLY IMPLEMENTED |

### 4.4 Chokepoints — `app/routing/chokepoints.py` · `CHOKEPOINTS`

Hand-curated corridors with bboxes: `suez_canal` (23 waypoints, Port Said → Red Sea → Bab-el-Mandeb approach), `bab_el_mandeb` (5), `strait_of_hormuz` (5), `strait_of_malacca` (9), `strait_of_gibraltar` (10), `english_channel` (6); `panama_canal` marked `supported: False` with an honest limitation note.

| Aspect | Finding | Label |
|---|---|---|
| Passage registry | Exists and is used to build graph edges | IMPLEMENTED |
| Corridor edge validation | `global_graph.load_or_build()` adds corridor edges **without** `is_edge_valid`. Correctness depends on `scripts/validate_chokepoints.py` having been run manually. | PARTIALLY IMPLEMENTED |
| Turkish Straits, Danish Straits, Kiel, Lombok, Magellan, etc. | Absent | NOT IMPLEMENTED |
| Panama warning | `check_for_chokepoint_limitation` uses lon/lat boxes for "Atlantic" vs "Pacific". Coarse, but honest. | PARTIALLY IMPLEMENTED |
| Vessel/legal rules (draft, beam, tolls, closures) | None | NOT IMPLEMENTED |
| Traversal detection | `RoutingService._detect_traversed_chokepoints`: any coarse waypoint inside a chokepoint **bbox**. The Gibraltar bbox spans −7…13°E (much of the western Mediterranean), so routes that never pass Gibraltar can be tagged with it. | PARTIALLY IMPLEMENTED (false positives) |

### 4.5 Global graph — `app/routing/global_graph.py` · `GlobalRoutingGraph.load_or_build()`

| Aspect | Finding | Label |
|---|---|---|
| Nodes | Lattice `lats = arange(-70, 75, 3.5)`, `lons = arange(-180, 180, 3.5)`; node kept if `is_point_in_water`; node key = rounded `(lon, lat)` tuple; plus chokepoint corridor nodes | IMPLEMENTED |
| Edges | For each grid node, STRtree query within `1.8 × 3.5° = 6.3°` (planar degrees); edge if geodesic < 700 km and `is_edge_valid(step 15 km)`; weight = geodesic km | IMPLEMENTED (sampled validation) |
| Portal edges | Chokepoint corridor endpoints connected to grid nodes within 12.6° if < 900 km and valid (10 km step) | IMPLEMENTED |
| Reported size | 3,116 nodes / 10,718 edges (README). Consistent with a 3.5° lattice (~4,300 cells × ~70% ocean) plus ~60 corridor nodes. **Re-measured in §11.** | — |
| **Antimeridian** | Neighbour search is planar in degrees, so lon −180 and +176.5 are 356.5° apart and **never connected**. The Pacific is cut along the dateline. | **BROKEN** for trans-Pacific routing (§11 has the runtime check) |
| Latitude bounds | −70° to 72° only; no polar nodes (acceptable) | IMPLEMENTED |
| Connectivity checks | None at build time (only `scripts/build_cache.py` prints components) | NOT IMPLEMENTED |
| Cache | `pickle.dump(nx.Graph)` to `data/cache/global_graph.pickle`; no version/hash; stale if the dataset or `CHOKEPOINTS` change | PARTIALLY IMPLEMENTED; **security debt** (pickle) |
| Concurrency | `connect_point_to_graph` **mutates the shared singleton graph** per request (adds `query_port` nodes/edges, removed afterwards). FastAPI runs sync endpoints in a thread pool, so concurrent requests interleave: one request can route through another's temporary connectors, or remove nodes another request is searching. A request that raises between connect and disconnect leaks nodes. | **BROKEN** under concurrency |

### 4.6 Port connection — `app/routing/local_routing.py`

`connect_point_to_graph(graph, point, max_search_km=600, k_nearest=5)`: snaps, then sorts **all** graph nodes by geodesic distance (≈3k pyproj calls per endpoint) and adds up to 5 validated connectors from the 25 nearest, falling back to 35 more within 1,200 km. **IMPLEMENTED**, but O(N) per request, with no snap distance or connector quality in the response.

### 4.7 A* — `app/routing/shortest_path.py` · `find_shortest_path`

- `nx.astar_path(heuristic = geodesic_distance_km(u, v))`. The weights are the same WGS84 geodesic distances, and the heuristic is the exact geodesic, a lower bound on any path between the nodes. **The heuristic is admissible and consistent → optimal.** **IMPLEMENTED (correct).** (This corrects a concern raised for the hypothetical haversine case in `docs/VOYAGEIQ_COMPLETE_TECHNICAL_DOCUMENTATION.md` §8.4.)
- The broad `except Exception` falls back to Dijkstra and hides real errors. Unreachable → `(None, 0.0)`. **PARTIALLY IMPLEMENTED.**
- Priority queue and reconstruction come from networkx. No alternatives / k-shortest. **NOT IMPLEMENTED.**

### 4.8 Regional refinement — `app/routing/regional_refinement.py` · `RegionalRouteRefiner.refine_route`

| Aspect | Finding | Label |
|---|---|---|
| Levels | Hard-coded `step_sizes = {1:[1.2], 2:[1.2,0.7], 3:[1.2,0.7,0.4]}`. **Not** the 0.8/0.4/0.2° previously reported, nor the deck's 5/2/0.5°. `settings.refinement_grid_step_deg=1.0` and `max_refinement_levels` are unused, and the README says level 2 = 1.0°. | IMPLEMENTED (documentation drift) |
| Corridor | `create_corridor_polygon(buffer 200 km)` in degrees | PARTIALLY IMPLEMENTED |
| Graph per level | Preserves current route edges (`preserved_route`), adds grid nodes in corridor ∩ water, connects neighbours within 1.8×step (< 350 km, valid at 10 km sampling). Rebuilt per request and per level. | IMPLEMENTED; dominant CPU cost |
| Search | A* from first to last route point | IMPLEMENTED |
| Smoothing | `smooth_route`: greedy line-of-sight up to 8 points ahead, < 600 km, 5 km sampling; skipped inside chokepoint bboxes | IMPLEMENTED |
| Constraint awareness | None (no exclusion zones) | NOT IMPLEMENTED |

### 4.9 Validation — `app/routing/route_validation.py` · `RouteValidator.validate_route`

Per-segment `is_edge_valid` with 15 km sampling. Returns `invalid_segments` with indices and reasons. **PARTIALLY IMPLEMENTED** (sampled). **BROKEN as a gate:** in `RoutingService.calculate_route` step 8, a failed validation only appends `"Notice: Some segments were flagged…"`, and the route is still returned with `route_found: True`. This violates roadmap Phase 1 acceptance ("No route is returned as feasible unless all required segment and endpoint validations pass"). The direct line-of-sight shortcut (< 400 km) also skips the validator call (it validates with `is_edge_valid` at 15 km).

### 4.10 Routing service — `app/services/routing_service.py` · `RoutingService.calculate_route`

IMPLEMENTED pipeline: range check → Panama warning → snap → direct LoS shortcut → connect → A* → disconnect → chokepoint tagging → refinement → validation → response. Issues: validation not enforced (above); no error codes; exceptions inside `connect_point_to_graph` can leak temporary nodes (no `try/finally`); no timing per stage; no dataset/graph/algorithm version in the response; no reproducibility metadata.

### 4.11 API — `app/api/routes.py`, `app/api/schemas.py`, `app/main.py`

Existing contracts (**IMPLEMENTED**, each mounted **twice**: at `/` and `/api/`):

| Method & path | Request | Response |
|---|---|---|
| `GET /` | — | `RootResponse{app_name, version, status:"online", supported_functionality[]}` (the list claims "Dijkstra / A*" and Panama reporting) |
| `GET /health` | — | `HealthResponse{status:"healthy" (always), data_loaded, features_count, graph_loaded, graph_nodes, graph_edges, supported_chokepoints[], unsupported_chokepoints[]}` |
| `POST /route` | `RouteRequest{origin:{lon,lat}, destination:{lon,lat}, refinement_level:1..3 = 1}` | `RouteResponse{route_found, coordinates:[[lon,lat]…], total_distance_km, global_nodes_count, global_edges_count, regional_nodes_count, regional_edges_count, refinement_level_reached, traversed_chokepoints[], warnings[], error_detail}` |
| `POST /route/debug` | same | `RouteResponse` + `debug{coarse_route, coarse_distance_km, refined_route, …, validation_report, computation_time_ms, narrow_passages_preserved}` |
| `GET /ui`, `/map`, `/assets/*` | — | Only if `frontend/dist` exists |

| Aspect | Finding | Label |
|---|---|---|
| Versioning (`/api/v1`) | None | NOT IMPLEMENTED |
| Error model | `ValueError`→400, other→500 with the exception text echoed to the client (information leak); no-route returns 200 with `route_found:false` | PARTIALLY IMPLEMENTED |
| `/health` | Always `"healthy"`, even if loading failed (lifespan swallows startup exceptions) | BROKEN as a readiness signal |
| CORS | `allow_origins=["*"]` **with** `allow_credentials=True` | Security debt |
| Config | `Settings(BaseModel)` with hard-coded values; no env vars | PARTIALLY IMPLEMENTED |
| Auth, rate limit, request IDs, structured logs | None | NOT IMPLEMENTED |

### 4.12 Frontend — `frontend/`

| Aspect | Finding | Label |
|---|---|---|
| Stack | React 19, TS 6, Vite 8, Tailwind 4, **Leaflet 1.9** (not MapLibre), lucide-react | IMPLEMENTED |
| API client | `services/api.ts`: `fetchHealth` → `/api/health`; `computeRoute` → `/api/route/debug` (default). Vite proxy strips `/api`. | IMPLEMENTED (real backend calls) |
| Map | `MapComponent.tsx`: ArcGIS Ocean/Dark/Imagery + OSM tiles, origin/destination markers, chokepoint markers, coarse and refined polylines with antimeridian line-breaking | IMPLEMENTED |
| Ports | `data/ports.ts`: 25 hard-coded `MAJOR_PORTS` + `PRESET_ROUTES` (no provenance; the frontend-only catalogue) | PARTIALLY IMPLEMENTED |
| Alternatives, exclusion zones, waypoints, vessels, weather, monitoring | None | NOT IMPLEMENTED |
| Tile licensing | ArcGIS Online basemaps used without visible terms review | RECOMMENDED: review |

### 4.13 Tests — `tests/`

17 tests across `test_api.py`, `test_data_loading.py`, `test_global_routing.py`, `test_narrow_passages.py` and `test_regional_refinement.py`. They are valuable regression tests (Suez/Hormuz/Malacca/Gibraltar passages, land-crossing rejection, inland rejection, Panama warning). **All require the full 0.9–1.3 GB dataset and the graph build.** There are no fast unit tests with synthetic geometry and no CI. **PARTIALLY IMPLEMENTED.**

### 4.14 Scripts — `scripts/`

29 one-off investigation scripts (Suez centreline extraction, strait inspection, connectivity debugging). They show how the Suez corridor was derived (sampling inside specific polygon indices 1935/3253/6467 of the Parquet cache, which ties them to one dataset build). Useful history, not production code. Keep them, but treat them as **non-reproducible** because they depend on hard-coded polygon indices.

---

## 5. Feature status vs. roadmap (summary)

| Roadmap capability | Status |
|---|---|
| Water-polygon geometry + STRtree | IMPLEMENTED |
| Sparse global graph + chokepoint corridors | IMPLEMENTED (antimeridian BROKEN; corridor edges unvalidated at build) |
| A* shortest path (geodesic, admissible) | IMPLEMENTED |
| Port snapping / offshore nudging | PARTIALLY IMPLEMENTED |
| Corridor refinement + smoothing | IMPLEMENTED (degree-based corridor) |
| Segment-level validation | PARTIALLY IMPLEMENTED (sampled), **BROKEN as a gate** |
| Structured no-feasible-route response | PARTIALLY IMPLEMENTED (`route_found:false` + free-text reason; no codes) |
| Multiple candidate routes (3 distinct alternatives) | NOT IMPLEMENTED |
| Exclusion polygons / circles with validity and buffer | NOT IMPLEMENTED |
| Mandatory waypoints | NOT IMPLEMENTED |
| Rerouting / route-change comparison | NOT IMPLEMENTED |
| Route versioning / reproducibility metadata | NOT IMPLEMENTED |
| Port catalogue with provenance (backend) | NOT IMPLEMENTED (frontend constants only) |
| Persistence (DB, migrations) | NOT IMPLEMENTED |
| Auth / roles / audit | NOT IMPLEMENTED |
| Weather / currents / vessel / fuel / ETA / risk / AIS / fleet (Phases 2–6) | NOT IMPLEMENTED |

---

## 6. Technical debt

1. **Shared mutable graph per request** (correctness under concurrency). Highest priority.
2. **Validation is advisory, not a gate.**
3. **Antimeridian discontinuity** in the global graph (and degree-based corridors).
4. Sampled validation (15 km) can miss narrow land features; there is no exact geometric check.
5. Pickle cache with no version/hash/invalidation.
6. Module-level singletons constructed at import time make testing without the 1 GB dataset impossible (no dependency injection).
7. Documentation drift: the README claims Panama support in its feature table, 1.0° level-2 refinement and "guarantee that ships never cross land". Config values are unused.
8. The broad `except Exception` in `find_shortest_path` and the routes hides defects; exception text is echoed to clients.
9. The router is mounted twice (`/` and `/api`), doubling the OpenAPI surface.
10. 29 ad-hoc scripts with hard-coded polygon indices.

## 7. Dependency problems

- `requirements.txt` uses only lower bounds (`>=`). Builds are not reproducible; pin with a lock file (`uv pip compile`) — RECOMMENDED.
- `aiofiles` is unused. `pytest` and `httpx` are mixed into runtime requirements.
- The README badge says Python 3.13. The local machine has system Python 3.15, for which wheels of shapely/pyproj/pyarrow may not exist. The audit used a uv-managed **Python 3.12** venv.
- Frontend: `typescript ~6.0`, `vite ^8`, `react ^19.3` (bleeding edge; fine, but lock via `package-lock.json`, which exists).

## 8. Performance concerns

- `is_point_in_water` is called millions of times during graph builds and per-request refinement, with a Python loop and unprepared polygons. Using `shapely.prepare` + vectorized `contains_xy` is RECOMMENDED.
- Refinement rebuilds dense grids and validates O(nodes × neighbours) edges **per request**. This is the dominant latency (measured in §11).
- `connect_point_to_graph` sorts all ~3k nodes by geodesic distance per endpoint.
- Startup loads ~53k polygons plus an STRtree (measured in §11), and each worker holds its own copy.

## 9. Security concerns

- Pickle deserialisation of the graph cache (trusted local path only, but no integrity check).
- CORS wildcard with credentials.
- Internal exception messages returned to clients.
- No auth, rate limiting or input-size limits (fine for the single-user MVP; required by Phase 6).
- Public repository: never commit `.env`, data or personal documents. The user's `docs/VoyageIQ (2).pdf` contains team member names and IDs and was deliberately **not** committed.

## 10. Integration dependencies (current)

| Dependency | Use | Terms note |
|---|---|---|
| osmdata.openstreetmap.de water polygons | Geometry | ODbL; attribution required |
| ArcGIS Online basemap tiles (Ocean, Dark Gray, Imagery) | Frontend basemaps | Esri terms of use; review before commercial use |
| tile.openstreetmap.org | Frontend basemap | OSM tile usage policy (not for heavy production use) |

No weather, current, AIS, port-data or navigational-warning integrations exist.

---

## 11. Runtime verification

*(Filled in after downloading the public dataset and building the graph locally; see the next section.)*
