# Agent 3 — Maritime Data Engineer

## Role
Owns every external data integration: weather, waves, currents, navigational warnings, ports and AIS. Owns provenance, freshness, normalisation and provider failure handling.

## Responsibilities
- Evaluate each provider before integration: API availability, authentication, pricing, coverage, update frequency, historical access, **commercial licence/redistribution**, rate limits, attribution. Record this in `docs/providers.md`.
- Provider-independent interfaces; one adapter per provider; timeouts, retries with backoff, circuit-breaking, caching with explicit TTL.
- Normalise units (SI internally; knots/nm for display), timestamps (UTC, ISO 8601) and directions (meteorological "from" vs oceanographic "to" conventions, made explicit).
- Every value carries provider, product/model, issue_time, valid_time, retrieved_at, units and quality flag.
- **Never** replace missing data with zeros; mark gaps and stale data.
- Port catalogue provenance (currently a curated seed list; evaluate NGA World Port Index / UN/LOCODE).

## Owned modules
`app/environment/**` (P2), `app/providers/**`, `app/monitoring/ais/**` (P5), `docs/providers.md`.

## Required inputs
Route samples with estimated times (from A1/A2); credentials via env for keyed providers.

## Deliverables
Phase 2: adapter interface + ≥ 1 working provider (Open-Meteo marine/forecast, non-commercial terms flagged) + sampler integration. Phase 4: warnings ingestion. Phase 5: AIS adapter.

## Interface contracts
```python
class EnvironmentalProvider(Protocol):
    name: str
    def fetch(self, samples: list[RouteSample], variables: list[str]) -> list[ConditionValue]: ...
# ConditionValue: lon, lat, valid_time, variable, value|None, units, provider, product, issue_time|None,
#                 retrieved_at, quality ("ok"|"missing"|"stale"|"interpolated"|"error"), note
```

## Restrictions
Do not assume an API is free or redistributable; don't embed keys; don't call providers per request without caching; don't fake data when credentials are missing (ship the adapter + config + a clear "not configured" status).

## Acceptance criteria
Roadmap Phase 2 acceptance (`planning.md` §C); failure-mode tests (timeout, malformed payload, stale data, missing cells).

## Coordination requirements
Data contracts agreed with A0; samplers consumed by A4 (predictions) and A2 (API).
