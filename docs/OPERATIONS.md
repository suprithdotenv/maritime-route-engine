# Operations

Commands assume the production stack on a VM in `/opt/voyageiq`:
`alias dc='docker compose -f docker-compose.yml -f docker-compose.prod.yml'`.

## Health

| Check | Expectation | Use for |
|---|---|---|
| `GET /api/v1/live` | `200 {"status":"alive"}` immediately after start, always | container healthcheck, restarts |
| `GET /api/v1/health` | `200 "ready"`; `503` while loading (≈ 5 s, longer on first start) or with `engine_reason_code` when startup failed | load balancer readiness, uptime monitor, deploy smoke test |
| nginx `GET /healthz` | `200 ok` | web container healthcheck |

Point an external uptime monitor (UptimeRobot, Better Stack, …) at `https://$DOMAIN/api/v1/health` every 1–5 min;
alert on non-200 for > 2 checks. `checks.route_queue_waiting` > 4 sustained means users are queueing.

## Logs

JSON lines on stdout, rotated by Docker (20 MB × 5 per service). Each request is logged once with method, path,
status, duration and client IP; every log line carries `request_id`, which is also returned to clients as
`X-Request-ID` and included in every error body — ask users for it.

```bash
dc logs -f backend                                   # live
dc logs backend --since 1h | grep '"level": "ERROR"' # errors
dc logs backend | grep <request_id>                  # one request
```

Useful messages: `Routing engine ready in …s`, `Loaded N precomputed port connectors`, `Routing engine failed to initialise [<CODE>]`,
`ENGINE_BUSY`, `ROUTE_TIMEOUT`, `Pruned N route sets`.

## Capacity and tuning

- One computation at a time per process; 0.1–9 s for catalogue-port routes, up to ~30 s for cold arbitrary
  fjord points. Up to 8 requests wait (≤ 30 s); more get `503 ENGINE_BUSY` with `Retry-After`. The UI retries
  once automatically.
- Memory: plan 4.5 GB steady for the API; `mem_limit` is 6 GB (`VOYAGEIQ_MEM_LIMIT`). If the container is
  OOM-killed (`docker inspect … State.OOMKilled`), raise the limit / host size — do not add workers.
- Abuse: per-IP limits (30 route requests/min, 600 API requests/min). Lower them in `.env` if a single client
  dominates; block persistent abusers at the firewall or Caddy.
- More capacity = more replicas (ARCHITECTURE.md → Concurrency model).

## Routine tasks

| Task | How |
|---|---|
| Deploy new code | Tag `v*` → approve in GitHub (DEPLOYMENT.md) |
| Update the dataset | New prefix in object storage → `VOYAGEIQ_DATA_BASE_URL` → `dc up -d` |
| Verify data on disk | `dc exec backend python -m scripts.data_pipeline verify` |
| Rotate the admin token | New value in `.env` → `dc up -d backend` (old token stops working immediately) |
| Inspect database | `dc exec backend python -c "import sqlite3;print(sqlite3.connect('/state/voyageiq.db').execute('select count(*) from exclusion_zones').fetchone())"` |
| OS updates | `apt-get upgrade` monthly; reboot → containers restart (`restart: unless-stopped`) |
| Image updates | CI rebuilds on every release; Trivy fails CI on fixable critical CVEs |

Route sets older than 72 h are pruned hourly (kept if a voyage references them).

## Backup and recovery

What needs backing up:
- **`state` volume** (`/state/voyageiq.db`): operator-created zones, vessels, voyages and approvals. Small.
- **`.env`**: secrets — keep it in your password manager, not in backups on the same host.
- Not needed: the `data` volume (re-fetched from object storage), images (GHCR), Caddy certificates
  (re-issued; the `caddy_data` volume avoids hitting rate limits on rebuilds).

Daily online backup (SQLite's backup API is safe while the server runs), e.g. from cron on the VM:

```bash
docker compose -f /opt/voyageiq/docker-compose.yml -f /opt/voyageiq/docker-compose.prod.yml exec -T backend \
  python -c "import sqlite3; s=sqlite3.connect('/state/voyageiq.db'); d=sqlite3.connect('/state/backup.db'); s.backup(d); d.close()"
docker cp voyageiq-backend-1:/state/backup.db /var/backups/voyageiq-$(date +%F).db
find /var/backups -name 'voyageiq-*.db' -mtime +14 -delete
# then copy /var/backups off the host (e.g. rclone to a private bucket)
```

**Restore:** stop the backend (`dc stop backend`), copy the file into the volume as `/state/voyageiq.db`
(`docker cp backup.db voyageiq-backend-1:/state/voyageiq.db` while stopped, or via a helper container), start
it (`dc start backend`). Migrations run automatically.

**Lost VM:** new VM → DEPLOYMENT.md steps 2–5 with the saved `.env` → restore the latest database backup.
The dataset downloads itself. Expect ~15 min plus DNS propagation if the IP changes.

## Runbooks

| Symptom | Check | Action |
|---|---|---|
| Health `503`, `engine_state: loading` for minutes | `dc logs backend` — still downloading? | Wait; first start downloads 1.2 GB |
| Health `503`, `engine_reason_code` set | Code table in DATA_PIPELINE.md | Usually `fetch --force` or fix `VOYAGEIQ_DATA_BASE_URL` |
| Container restarting, exit 137 | OOM | Bigger host / `VOYAGEIQ_MEM_LIMIT` |
| Container exits at start with config error | `dc logs backend`: `Configuration error: …` | Fix `.env` (token length, CORS `*`, write access) |
| Many `ENGINE_BUSY` | Queue saturated | Lower rate limits, add a replica |
| Many `ROUTE_TIMEOUT` | Which points? | Usually inner-harbour clicks; consider adding the port to the catalogue and rebuilding connectors |
| `502` from the site | `dc ps` — backend healthy? | `dc up -d`; check logs |
| TLS errors | `dc logs caddy` | DNS must point to the VM; ports 80/443 open |
