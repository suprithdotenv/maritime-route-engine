# Decisions

| # | Date | Decision | Why |
|---|---|---|---|
| 1 | 2027-01-02 | Keep the Python route engine; add a separate FastAPI service around it as the platform API | The engine is validated against 53,324 water polygons, needs about 4 GB and serialises geometry work. Accounts, voyages and monitoring must stay responsive and restart independently. |
| 2 | 2027-01-02 | New API under `/api/platform/v1`, engine API unchanged | No break for the existing planner or API users. |
| 3 | 2027-01-02 | Plain PostgreSQL for the platform, Shapely for area crossings; the engine keeps SQLite | Only a handful of curated areas are intersected, which Shapely does in memory. A spatial database extension would add weight without a use. |
| 4 | 2027-01-02 | Weather goes through the engine's adapter | One place for licence mode, caching, units and quality flags. |
| 5 | 2027-01-02 | ML trained on synthetic data, always labelled, `validated:false` | No voyage-outcome data exists. This proves the pipeline, not accuracy. |
| 6 | 2027-01-02 | Ranking: hard constraints first, then relative-to-best weighted scores | Min-max scaling exaggerates small differences between two or three candidates. |
| 7 | 2027-01-02 | Security areas are a dated, approximate reference set; the NGA feed is off by default | NGA's API answered 503 on this date. Presenting stale areas as live would be dangerous. |
| 8 | 2027-01-02 | Short JWT in memory plus rotating HttpOnly refresh cookie | Limits what a script injection can steal and allows revocation. |
| 9 | 2027-01-02 | Panama Canal as a buffered OSM centreline in the water geometry | One mechanism for all checks; no validator exceptions. |
| 10 | 2027-01-02 | The platform API is Python FastAPI; an unpublished Spring Boot draft was dropped | Owner decision: one language for the engine, the models and the platform. |
