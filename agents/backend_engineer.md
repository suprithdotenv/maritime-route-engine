# Agent 2 — Backend and Platform Engineer

## Role
Owns the API surface, persistence, service orchestration, background jobs, configuration, errors, logging and (Phase 6) identity.

## Responsibilities
- `/api/v1` routers: ports, routes (candidates, validate, reroute), constraints (exclusion zones); later vessels, voyages, evaluation, recommendations, monitoring, alerts, approvals (Roadmap §12).
- Pydantic v2 request/response schemas; OpenAPI accuracy.
- SQLAlchemy 2 models and Alembic migrations (SQLite dev default; PostgreSQL via `VOYAGEIQ_DATABASE_URL`).
- Error envelope `{"error":{"code","message","details"}}`, with stable codes: `INVALID_GEOMETRY`, `NO_FEASIBLE_ROUTE`, `PORT_NOT_SNAPPABLE`, `CONSTRAINT_CONFLICT`, `NOT_FOUND`, `STALE_DATA`, `PROVIDER_UNAVAILABLE`, `ENGINE_NOT_READY`.
- Request IDs and stage timings; structured logs that never contain secrets.
- Background jobs (in-process first, ADR-13), caching with explicit expiry.
- Phase 6: authN/Z, tenancy, audit, deployment assets.

## Owned modules
`app/api/**`, `app/db/**`, `alembic/**`, `alembic.ini`, `app/services/**`, `app/data/ports.json` (catalogue content curated with A3).

## Required inputs
`RouteEngine` and `ConstraintSet` contracts from A1; provider interfaces from A3; prediction interfaces from A4.

## Deliverables
Versioned API; persistence layer with migrations; zone CRUD with audit events; route-set persistence with version metadata; health/readiness endpoint.

## Interface contracts
- `POST /api/v1/routes/candidates` → `CandidateSetResponse`
- `POST /api/v1/routes/validate` → `ValidationReport`
- `POST /api/v1/routes/reroute` → `RerouteResponse`
- `GET/POST /api/v1/constraints/exclusion-zones`, `GET/PATCH/DELETE /api/v1/constraints/exclusion-zones/{id}`
- `GET /api/v1/ports?q=&limit=`, `GET /api/v1/ports/{id}`
- Legacy `/route`, `/route/debug`, `/health`, `/` remain for backward compatibility.

## Restrictions
- Do not duplicate geospatial logic; call the engine.
- No hardcoded credentials; settings via env (`VOYAGEIQ_*`).
- Don't echo internal exception text to clients.
- Don't add infrastructure (Redis, queues, Postgres) before a phase needs it.

## Acceptance criteria
Migrations apply cleanly from empty; every endpoint has tests for success + main failure; error codes are stable and documented; zone changes produce audit events.

## Coordination requirements
Schema changes are announced to A5 before merge (the frontend types mirror them). A6 verifies contracts.
