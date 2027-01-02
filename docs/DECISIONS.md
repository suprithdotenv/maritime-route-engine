# Decisions

| # | Date | Decision | Why |
|---|---|---|---|
| 1 | 2027-01-02 | Keep the Python route engine; add Spring Boot around it as the platform API | The engine is validated against 53,324 water polygons and Java has no equivalent geometry stack in the repo. Rewriting would add risk and no user value. |
| 2 | 2027-01-02 | New API under `/api/platform/v1`, engine API unchanged | No break for the existing planner or API users. |
| 3 | 2027-01-02 | PostgreSQL + PostGIS for the platform; the engine keeps SQLite | Areas intersecting route segments is a spatial query; the engine only stores short-lived route sets. |
| 4 | 2027-01-02 | Weather goes through the engine's adapter | One place for licence mode, caching, units and quality flags. |
| 5 | 2027-01-02 | ML trained on synthetic data, always labelled, `validated:false` | No voyage-outcome data exists. This proves the pipeline, not accuracy. |
| 6 | 2027-01-02 | Ranking: hard constraints first, then relative-to-best weighted scores | Min-max scaling exaggerates small differences between two or three candidates. |
| 7 | 2027-01-02 | Security areas are a dated, approximate reference set; the NGA feed is off by default | NGA's API answered 503 on this date. Presenting stale areas as live would be dangerous. |
| 8 | 2027-01-02 | Short JWT in memory plus rotating HttpOnly refresh cookie | Limits what a script injection can steal and allows revocation. |
| 9 | 2027-01-02 | Panama Canal as a buffered OSM centreline in the water geometry | One mechanism for all checks; no validator exceptions. |
