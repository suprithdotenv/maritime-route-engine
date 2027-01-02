# Environmental and maritime data providers

_Owner: A3 (Maritime Data). Each provider is evaluated before integration. Licence terms change, so re-check them before any commercial deployment._

| Provider | Data | Access | Licence / commercial use | Status in VoyageIQ |
|---|---|---|---|---|
| Open-Meteo Marine + Forecast | Waves (height, direction, period), ocean currents, 10 m wind and gusts, visibility; hourly, up to 16 days | HTTP JSON. Free endpoints need no key. Commercial endpoints (`customer-` hosts) need an `apikey`. | Data is CC BY 4.0 and must be attributed. **Free tier is non-commercial only.** Commercial use needs a paid subscription (terms checked 2026-12-11). | Adapter implemented (`app/environment/providers/open_meteo.py`). **Disabled by default.** Enable with `VOYAGEIQ_OPEN_METEO_MODE=non_commercial` or `commercial` (+ `VOYAGEIQ_OPEN_METEO_API_KEY`). |
| Copernicus Marine (CMEMS) | Currents, waves, SST (analysis and forecast) | Account plus the `copernicusmarine` toolkit or OPeNDAP | Free with registration. Licence requires attribution. Check redistribution terms. | PLANNED (Phase 2 second adapter) |
| NOAA GFS / WaveWatch III | Wind and waves, global | NOMADS GRIB2 | US public domain | PLANNED (needs a GRIB pipeline) |
| NGA MSI navigational warnings (NAVAREA IV/XII, HYDROLANT/HYDROPAC) | Navigational warnings | Public API | US government | PLANNED (Phase 4, as `system_candidate` zones needing human review) |
| AIS (e.g. AISHub, Spire, MarineTraffic) | Vessel positions | Varies | Mostly commercial and restrictive | PLANNED (Phase 5, adapter interface only until credentials exist) |

## Rules enforced by the adapters
- Units are SI internally. Wave direction is the direction waves come FROM, and wind direction likewise. Current direction is the direction the current flows TOWARDS.
- Every value carries: provider, product, valid_time, retrieved_at, units and a quality flag (`ok`, `missing`, `stale`, `error`, `not_configured`).
- Missing, failed or out-of-horizon data is `value=null` with a quality flag. It is **never** filled with zero.
- Timeouts (15 s), retries with exponential backoff on 5xx and 429, and a 30-minute response cache.
- API keys come only from environment variables. They are never logged and never echoed back.
