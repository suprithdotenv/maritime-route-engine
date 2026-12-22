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
`ENGINE_BUSY`, `ROUTE_TIMEOUT`, `Pruned N route sets`, `Reset prepared geometry indexes`,
`WARNING: could not reach … serving the installed dataset`.

## Capacity and tuning

- One computation at a time per process; 0.1–5 s for catalogue-port routes, 1–13 s measured for a cold
  arbitrary coastal point (each point's harbour search is capped at 30 s, the whole request at 60 s →
  `503 ROUTE_TIMEOUT`). Up to 8 requests wait (≤ 75 s); more get `503 ENGINE_BUSY` with `Retry-After`. The UI
  retries once automatically.
- Fair share: each client (IP; IPv6 per /64) has one computation in flight or queued and 120 engine-seconds
  per 10 minutes; beyond that `429 RATE_LIMITED` (scope `route concurrency` / `route compute time`). Tested:
  three heavy cold requests from one client and three normal ones from others — the others were served in
  ≤ 6.6 s. A determined attacker with many IPs can still fill the queue; put Cloudflare or similar in front
  if that matters.
- Memory: ~3.5 GB when ready. GEOS prepared indexes grow as coastlines are touched (up to 7.7 GB if all
  are), so the API resets them under the engine lock when RSS exceeds `VOYAGEIQ_PREPARED_RESET_RSS_MB`
  (5,000; ~0.1 s, log `Reset prepared geometry indexes`). Measured peak 5.24 GB over 96 varied requests;
  `mem_limit` is 6 GB (`VOYAGEIQ_MEM_LIMIT`). If the container is OOM-killed (`docker inspect …
  State.OOMKilled`), raise the limit / host size and the threshold together — do not add workers.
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
| Image updates | CI rebuilds on every release; Trivy scans both images and fails CI on fixable critical CVEs; Dependabot opens weekly update PRs (actions are pinned to commit SHAs — review upstream before merging) |

Route sets older than 72 h are pruned hourly (kept if a voyage references them).

## Backup and recovery

What needs backing up:
- **`state` volume** (`/state/voyageiq.db`): operator-created zones, vessels, voyages and approvals. Small.
- **`.env`**: secrets — keep it in your password manager, not in backups on the same host.
- Not needed: the `data` volume (re-fetched from object storage), images (GHCR), Caddy certificates
  (re-issued; the `caddy_data` volume avoids hitting rate limits on rebuilds).

Daily online backup with `deploy/backup.sh` (SQLite's backup API, safe while the server runs; the copy is
integrity-checked and nothing is left in the volume), e.g. from cron on the VM:

```bash
cd /opt/voyageiq && export COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml"
deploy/backup.sh /var/backups/voyageiq-$(date +%F).db
find /var/backups -name 'voyageiq-*.db' -mtime +14 -delete
# then copy /var/backups off the host (e.g. rclone to a private bucket)
```

**Restore** (stops the API for a few seconds):

```bash
cd /opt/voyageiq && COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml" \
  deploy/restore.sh /var/backups/voyageiq-2026-12-01.db
```

The script checks the file, streams it into the volume, removes the old `-wal`/`-shm` files (they belong
to the replaced database; left in place they corrupt it) and sets ownership to the API's user (uid 10001;
a file copied in as root makes every write fail with 500). Migrations run on start. Tested end to end:
backup → delete a zone → restore → zone back, writes succeed.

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
