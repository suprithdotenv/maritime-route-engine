# Service contracts

Binding contracts between the web UI, the platform backend (`backend/`, FastAPI), the route engine (`app/`,
FastAPI) and the ML service (`ml-service/`, FastAPI). Change this file first, then the code on both sides.

Common rules
- JSON, `camelCase` on the platform API; `snake_case` on the two Python services.
- Times are ISO-8601 UTC. Distances nm, speeds kn on the platform API; environmental values are SI.
- Missing data is `null` plus a status. It is never replaced by zero or by an invented value.
- Error envelope everywhere: `{"error":{"code":"…","message":"…","details":{},"requestId":"…"}}`
  (`request_id` on the Python services).
- **Data status** enum, used wherever external data is shown:
  `LIVE` (fetched from the provider for this calculation) · `CACHED` (earlier fetch, still within its lifetime) ·
  `HISTORICAL` (dated reference material) · `SYNTHETIC` (development data or a model trained on it) · `UNAVAILABLE`.

## 1. Platform API (`/api/platform/v1`, port 8081)

nginx routes `/api/platform/` to the platform backend and every other `/api/` path to the route engine, so the
existing public engine API is unchanged.

### Auth
Access token: signed JWT, 15 min, sent as `Authorization: Bearer`. Refresh token: opaque, stored hashed, rotated on
every use, reuse revokes the family; `HttpOnly; SameSite=Strict; Path=/api/platform/v1/auth` cookie `viq_refresh`.

| Method | Path | Body → result |
|---|---|---|
| POST | `/auth/register` | `{email,password,displayName}` → 201 `AuthResponse` |
| POST | `/auth/login` | `{email,password}` → `AuthResponse` |
| POST | `/auth/refresh` | cookie → `AuthResponse` |
| POST | `/auth/logout` | cookie → 204 |
| GET | `/me` | → `User` |
| PATCH | `/me` | `{displayName?,priorities?}` → `User` |
| POST | `/me/password` | `{currentPassword,newPassword}` → 204, revokes all refresh tokens |

`AuthResponse = {accessToken, expiresInSeconds, user: User}`
`User = {id,email,displayName,role:"OPERATOR"|"ADMIN",priorities:Priorities,createdAt}`
`Priorities = {safety,fuel,time,cost}`: integers 0–100, at least one above 0; normalised by the decision engine.
Passwords: 12–128 characters. Login failures give one generic message and are rate limited per IP and per account.

### Vessels (owned by the signed-in user; another user's id gives 404)
`GET /vessels`, `POST /vessels`, `GET|PUT|DELETE /vessels/{id}` (delete gives 409 if a voyage uses it).
`VesselInput = {name, vesselType:"container"|"bulk_carrier"|"tanker"|"lng_carrier"|"general_cargo"|"ro_ro"|"passenger"|"other",
imoNumber?, dwtT?, lengthM?, beamM?, designDraftM?, serviceSpeedKn, refSpeedKn?, refConsumptionTpd?,
fuelType:"HFO"|"LFO"|"VLSFO"|"MDO"|"MGO"|"LNG", maxWaveHeightM?, dailyOperatingCostUsd?}`; `Vessel` adds `id, createdAt, updatedAt`.
IMO numbers are check-digit validated.

### Voyages
`Place = {name, lon, lat}` · status: `DRAFT → PLANNED → ROUTE_SELECTED → ACTIVE → COMPLETED`, or `CANCELLED`.

| Method | Path | Notes |
|---|---|---|
| GET | `/voyages?status=&page=&size=` | `Page<VoyageSummary> = {items,page,size,total}` |
| POST | `/voyages` | `{name,vesselId,origin:Place,destination:Place,departureTime,speedKn?,loadFactor?(0–1),fuelPriceUsdPerT?,priorities?}` → 201 `Voyage` |
| GET | `/voyages/{id}` | `Voyage` (with `latestPlan` or null) |
| PATCH | `/voyages/{id}` | editable until ACTIVE; changing inputs clears the selection and returns to DRAFT |
| DELETE | `/voyages/{id}` | not while ACTIVE (409) |
| POST | `/voyages/{id}/plan` | runs the pipeline → `Plan`; a new plan is a new immutable record |
| GET | `/voyages/{id}/plans/{planId}` | `Plan` |
| POST | `/voyages/{id}/rescore` | `{priorities}` → a new immutable `Plan` (new id, becomes `latestPlan`) re-ranked from stored predictions, no external calls |
| POST | `/voyages/{id}/select` | `{planId,candidateId,acknowledgeLimitations:true,overrideReason?}`; the reason is required if the choice is not the recommendation, which includes infeasible candidates |
| POST | `/voyages/{id}/start` | ROUTE_SELECTED → ACTIVE; 409 when the planned departure is more than two days away |
| POST | `/voyages/{id}/positions` | `{lon,lat,reportedAt,speedKn?}`; master-reported, not AIS |
| POST | `/voyages/{id}/monitor` | re-evaluates the remaining route now → `MonitoringSnapshot` (also scheduled) |
| GET | `/voyages/{id}/monitoring` | `{snapshots:[MonitoringSnapshot],positions:[…],alerts:[Alert]}` |
| POST | `/voyages/{id}/complete`, `/cancel` | `complete` accepts `{actualFuelT?,actualArrival?}` (future training data) |
| GET | `/alerts?unacknowledged=true` · POST `/alerts/{id}/acknowledge` | across the user's voyages; ending a voyage resolves its alerts |
| GET | `/dashboard` | `{activeVoyages:[VoyageSummary],recentVoyages:[VoyageSummary],openAlerts:[Alert],counts:{vessels,voyages,active,alerts}}` |

`VoyageSummary = {id,name,vesselId,vesselName,origin,destination,departureTime,status,selectedCandidateLabel,distanceNm,riskScore,fuelT,openAlerts,updatedAt}`
`Voyage = VoyageSummary + {speedKn,loadFactor,fuelPriceUsdPerT,priorities,latestPlan:Plan|null,selection:{planId,candidateId,selectedAt,overrideReason}|null}`

```
Plan = { id, voyageId, createdAt, priorities, candidates:[PlanCandidate],   # ranked, best first
  recommendation: { candidateId|null, headline, reasons:[string], tradeoffs:[string], cautions:[string], confidence:"LOW"|"MEDIUM"|"HIGH" },
  sources: [DataSource], degraded: bool, warnings:[string], limitations:[string], engineVersions:{}, models:{risk:ModelInfo,fuel:ModelInfo}|null }
PlanCandidate = { id, label, rank, recommended, feasible, violations:[string], coordinates:[[lon,lat]],
  distanceNm, durationHours, eta, passages:[{id,name}],
  fuel: {valueT,lowT,highT,co2T,method}|null,  cost:{fuelUsd,operatingUsd,totalUsd}|null,
  risk: {score,low,high,classification:"LOW"|"MODERATE"|"HIGH"|"SEVERE"}|null,
  weather: {coverage(0–1),waveCoverage(0–1),maxWaveHeightM,maxWindSpeedMs,maxGustMs,minVisibilityM,maxCurrentMs},   # null values when unavailable
  security: {maxLevel(0–4),areas:[{id,name,level,distanceNm}]},
  score: {total(0–100, higher is better),components:[{key:"safety"|"fuel"|"time"|"cost",weight,value,contribution,detail}]},
  explanation:[string], segments:[Segment], warnings:[string] }
Segment = { index,start:[lon,lat],end:[lon,lat],coordinates:[[lon,lat]],distanceNm,headingDeg,eta,
  conditions:{waveHeightM,waveDirectionDeg,wavePeriodS,windSpeedMs,windDirectionDeg,windGustMs,currentSpeedMs,currentDirectionDeg,visibilityM,status},
  securityLevel, riskScore, riskClassification, riskFactors:[{feature,label,contribution}], fuelT }
DataSource = { kind:"ROUTING"|"WEATHER_OCEAN"|"SECURITY"|"RISK_MODEL"|"FUEL_MODEL", provider, status:DataStatus, retrievedAt, validUntil, coverage, attribution, note }
ModelInfo = { name, version, trainingData:"SYNTHETIC"|"OBSERVED", trainedAt, validated:false, notice }
MonitoringSnapshot = { id, at, position:{lon,lat,source:"REPORTED"|"ESTIMATED"}, remainingNm, riskScore, maxWaveHeightM, maxWindSpeedMs, fuelRemainingT, eta, sources:[DataSource], changes:[string] }
Alert = { id, voyageId, voyageName, type:"WEATHER"|"RISK"|"SECURITY"|"ETA"|"OFF_ROUTE"|"DATA", severity:"INFO"|"WARNING"|"CRITICAL", title, message, createdAt, acknowledgedAt, resolvedAt }   # one unresolved alert per type
```

### Reference and system
- `GET /security/areas` → `{items:[{id,name,level(0–4),category,summary,guidance,geometry:GeoJSON,source,sourceUrl,publishedAt,reviewedAt,status:DataStatus,approximate:bool}],sources:[DataSource]}`
- `GET /system/status` → `{services:[{name:"route-engine"|"ml-service"|"database"|"weather"|"security-feed",state:"UP"|"DEGRADED"|"DOWN"|"DISABLED",detail,checkedAt}]}`
- `GET /health` (public) → `{status,database,mlService}`, 503 without a database.
- `/live`, `/ready` (not proxied publicly). OpenAPI at `/docs` outside production.

### Error codes
`VALIDATION_ERROR` 400 · `UNAUTHENTICATED` 401 · `FORBIDDEN` 403 · `NOT_FOUND` 404 · `CONFLICT`/`INVALID_STATE` 409 ·
`NO_FEASIBLE_ROUTE` 422 (engine reason in details) · `RATE_LIMITED` 429 · `ROUTE_ENGINE_BUSY`/`ROUTE_ENGINE_UNAVAILABLE` 503 ·
`INTERNAL` 500, or 503 when the database is unavailable. Other 4xx (405, 413) use `VALIDATION_ERROR`. Errors from nginx itself
(502, 504, an oversized or malformed request) are HTML: clients must go by the status.

### Degraded behaviour
Without the route engine no plan can be made (503). Without weather: predictions run with nulls, coverage 0, and the
recommendation's confidence is LOW. Without the ML service: `risk` and segment risk are null, fuel falls back to the cube-law
baseline (`method:"cube_law_baseline"`) when the vessel has a reference point, ranking uses the remaining components
with their weights renormalised, and `degraded` is true. Security falls back to the stored reference areas.

## 2. Route engine (existing, `/api/v1`, port 8000)
The platform uses `POST /routes/candidates` (`persist:false`) and `POST /environment/route-conditions`. Calls for a user
carry `X-Forwarded-For: <client ip>` so the engine's fair-share limits apply per end user; monitoring calls run serially.
The platform handles `503 ENGINE_BUSY/ENGINE_NOT_READY` and `429` with a bounded retry that honours `Retry-After`.
Route-condition variables: `wave_height, wave_direction, wave_period, current_speed, current_direction, wind_speed_10m,
wind_direction_10m, wind_gusts_10m, visibility` (m/s, m, s, deg).

## 3. ML service (`/v1`, port 8100, internal only)
`POST /v1/predict`
```
{ vessel:{vessel_type,dwt_t,length_m,beam_m,design_draft_m,service_speed_kn,ref_speed_kn,ref_consumption_tpd,load_factor},   # nullable except type and service speed
  routes:[{candidate_id, segments:[{index,lon,lat,heading_deg,distance_nm,speed_kn,month,
    wave_height_m,wave_period_s,wave_direction_deg,wind_speed_ms,wind_gust_ms,wind_direction_deg,
    current_speed_ms,current_direction_deg,visibility_m,security_level,in_restricted_passage}]}] }      # environmental values nullable
```
Limits: ≤5 routes, ≤500 segments each.
```
{ routes:[{candidate_id,
    risk:{score(0–100),low,high,classification:"LOW"|"MODERATE"|"HIGH"|"SEVERE",
          segments:[{index,score,low,high,classification,contributions:[{feature,label,contribution}]}], explanation:[string]},
    fuel:{value_t,low_t,high_t,method,segments:[{index,value_t}],assumptions:[string]},
    data_coverage(0–1), warnings:[string]}],
  models:{risk:{name,version,training_data:"SYNTHETIC",trained_at,validated:false,notice},fuel:{…}} }
```
Wind and wave directions are where they come FROM; current direction is where it flows TO.
Classification: <25 LOW, <50 MODERATE, <75 HIGH, otherwise SEVERE. Route risk is exposure-aware: dominated by the worst
segments, not the plain mean, so a short severe stretch is not averaged away.
Semantics
- Fuel needs the vessel's reference speed and consumption, and a speed within 0.5–1.3× of the reference. Otherwise
  `value_t`, `low_t`, `high_t` and segment values are `null` with `method:"not_estimated"`; normally
  `method:"ml_multiplier_on_cube_law"`. CO₂ is computed by the platform from the fuel type.
- `speed_kn` is speed through water. Unknown fields, duplicate candidate ids and duplicate segment indexes give 400.
- `contributions` add up to the segment score; the last entry is always `calm_reference`.
- `data_coverage` is the distance-weighted share of weather and ocean inputs present (security excluded).
- **Missing weather hides danger**: a segment without wave height and wind is at least MODERATE, and its upper bound is
  wide. The platform must never let a route rank better because its weather is missing: compare candidates on the upper
  risk bound when their coverage differs materially, show coverage, and lower the confidence.

`GET /v1/live`, `GET /v1/health` (503 until models are loaded), `GET /v1/models` (model cards with metrics).
