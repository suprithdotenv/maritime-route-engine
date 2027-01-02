# VoyageIQ platform API

FastAPI service for accounts, vessels, voyages, explained route plans and monitoring: `/api/platform/v1`, port 8081.
The contract is in `docs/API_CONTRACTS.md`, section 1. It calls the route engine and the ML service and stores its data
in PostgreSQL.

| Module | Responsibility |
|---|---|
| `decision.py` | Hard limits, scoring and the explained recommendation (pure) |
| `evaluator.py` | Segments, forecasts, security areas and predictions for a set of routes |
| `planning.py` | Builds, re-ranks and stores immutable plans |
| `monitoring.py` | Positions, alert rules, hourly re-evaluation of active voyages |
| `voyages.py`, `vessels.py`, `auth.py` | Resources, life cycle, sign-in and token rotation |
| `areas.py`, `data/security_areas.json` | Curated security reference areas. Dated and approximate, not a live feed |

## Develop

```bash
uv venv --python 3.12 .venv && VIRTUAL_ENV=.venv uv pip install -r requirements.txt -r requirements-dev.txt
.venv/bin/ruff check . && .venv/bin/pytest -q                       # SQLite; the engine and models are stubbed
TEST_DATABASE_URL=postgresql+psycopg://… .venv/bin/pytest -q        # DROPS all platform tables in that database

export PLATFORM_ENV=development PLATFORM_JWT_SECRET=$(openssl rand -hex 32)
.venv/bin/alembic upgrade head && .venv/bin/uvicorn platform_api.main:create_app --factory --port 8081
```

Schema changes: edit `db.py`, run `alembic revision --autogenerate -m "…"` against PostgreSQL, review the file. Never
edit an applied migration. The container runs `alembic upgrade head` before it starts.

## Settings

| Variable | Default | |
|---|---|---|
| `PLATFORM_DATABASE_URL` | SQLite file | PostgreSQL is mandatory in production |
| `PLATFORM_JWT_SECRET` | none | Required, 32 bytes or more |
| `ROUTE_ENGINE_URL`, `ML_SERVICE_URL` | localhost | |
| `PLATFORM_ENV` | `production` | `/docs` is served only outside production |
| `PLATFORM_ADMIN_EMAIL`, `PLATFORM_ADMIN_PASSWORD` | none | Creates an administrator; never promotes an account |
| `PLATFORM_COOKIE_SECURE` | `true` | |
| `PLATFORM_ALLOWED_ORIGINS` | same host | Extra browser origins for the sign-in endpoints |
| `PLATFORM_MONITOR_INTERVAL_MIN` | `60` | |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | Proxies whose `X-Forwarded-For` is believed |

Run exactly one worker process: rate limits and calculation slots are kept in memory.
