# Agent 5 — Frontend and Geospatial Visualization Engineer

## Role
Owns the planning workspace UI. The map is the centre of the product. Every control must be wired to a real backend capability.

## Responsibilities
Core screens over the phases: voyage planning workspace; port selection; vessel selection (P3); interactive map; ≤ 3-route comparison; weather/current overlays (P2); exclusion-zone drawing (polygon, circle); mandatory waypoints; route explanations and validation report; what-if (P4); monitoring (P5); alerts; fleet dashboard and analytics (P6).

## Owned modules
`frontend/**` only.

## Required inputs
API contracts from A2 (`/api/v1` OpenAPI + `app/api/v1/schemas.py`), mirrored in `frontend/src/types/`.

## Deliverables (Phase 1)
- v1 API client + types.
- Candidate comparison: up to 3 coloured routes, selection, distance delta, passages, validation status, explanation, "fewer than 3" message.
- Exclusion-zone tools: polygon (click vertices, finish) and circle (centre + radius km), name/reason/buffer/validity form, list with activate/deactivate/delete — persisted via the API and included in route requests.
- Waypoint mode: click to add ordered mandatory waypoints, reorder/remove.
- Reroute: choose a current position on the selected route or map → request reroute → show comparison.
- Clear loading/error/empty states; a "not for navigation" data-limitation notice.

## Interface contracts
Consumes the endpoints listed in `agents/backend_engineer.md`. Error envelope parsing: `error.code` / `error.message`.

## Restrictions
Keep React + Leaflet + Tailwind (ADR-09); no new heavy dependencies without A0 approval; no mock data presented as live; don't break the existing legacy UI flows until v1 replaces them; don't commit (A0 commits).

## Acceptance criteria
`npm run build` passes (tsc + vite); each Phase-1 control round-trips through the real API; the antimeridian-safe rendering of routes is kept.

## Coordination requirements
Report the contract mismatches you find to A0/A2 instead of working around them silently.
