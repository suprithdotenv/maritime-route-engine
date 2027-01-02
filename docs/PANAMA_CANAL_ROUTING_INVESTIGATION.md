# Panama Canal routing

**Problem.** The routing water geometry is the OpenStreetMap *coastline* water-polygon product: sea-level salt water
only. The canal's summit level (Gatún Lake, Culebra Cut, the lock chambers) is fresh water, so the isthmus was solid
land and every Atlantic–Pacific route went round South America.

**Solution.** `scripts/build_inland_waterways.py` extracts the navigation centreline from OSM `waterway=canal` ways into
`app/data/inland_waterways.json` (way ids, lock positions and extract checksum included). `app/geo/inland_waterways.py`
buffers it by 100 m and the spatial index adds that channel to the water polygons. Snapping, edge checks, exact
validation and refinement therefore treat the canal as water through one mechanism, without exceptions in the validator.

**Result** (real dataset, 2027-01-02; graph 3,216 nodes / 10,935 edges, rebuilt in 14 s). All candidates pass exact
segment validation.

| Route | Shortest candidate | Passage |
|---|---|---|
| Caribbean (15°N 75°W) → Pacific (20°N 110°W) | 2,790 nm | Panama |
| New York → Los Angeles | 5,656 nm | Panama |
| Mumbai → Alexandria (regression) | 3,768 nm, unchanged | Bab-el-Mandeb, Suez |

**Not modelled.** Lock transit and waiting time, Panamax/Neopanamax limits, draft restrictions, booking and tolls.

**Upgrading.** Graph algorithm 2.2.0 makes older graph caches stale (`GRAPH_CACHE_STALE`). Rebuild and republish the
dataset (`python -m scripts.data_pipeline build --rebuild-graph`) before deploying this version.
