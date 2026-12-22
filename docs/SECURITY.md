# Security

## Reporting

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security → Advisories) on
this repository rather than in public issues. Include the request id (`X-Request-ID`) if relevant.

## Threat model

VoyageIQ is a public, anonymous web application. It holds no personal data and no user accounts: visitors'
own exclusion zones and vessels stay in their browser. The assets worth protecting are **availability** (the
engine is CPU- and memory-heavy), **integrity of shared records** (operator zones apply to everyone's routes),
the **operator token**, and the **host**.

| Threat | Control |
|---|---|
| Anonymous tampering with shared zones/vessels/voyages | `VOYAGEIQ_WRITE_ACCESS=token` (production default; `open` refused at startup in production); bearer token ≥ 24 chars, constant-time comparison; separate write rate limit |
| CPU exhaustion by expensive routes | Per-IP route limit (30/min), one computation per process with bounded queue (8, 30 s), 60 s cooperative compute budget, caps on waypoints/alternatives/zones/points |
| Request flooding | Per-IP API limit (600/min), bounded limiter state (idle keys swept, table capped), nginx/Caddy in front |
| Memory exhaustion via large bodies | 2 MiB limit enforced while streaming (also for chunked bodies) and in nginx |
| Process crash via concurrency (GEOS) | Compute gate serialises all geometry work (regression test spawns concurrent load in a subprocess) |
| IP spoofing to evade limits | uvicorn trusts `X-Forwarded-For` only from `FORWARDED_ALLOW_IPS`; nginx only from the TLS proxy's fixed address; nginx overwrites the header it forwards |
| Malicious or corrupted data artifacts | SHA-256 manifest; the graph pickle is verified **before** unpickling; fetch accepts only known file names over HTTPS, verifies size and hash, installs all-or-nothing |
| Information disclosure | Generic 500 body with request id only; readiness shows reason codes, not paths; debug endpoint off in production; no server header; API docs can be disabled |
| Browser attacks (XSS, clickjacking) | CSP (`script-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `nosniff`, strict referrer policy, Permissions-Policy, HSTS (Caddy); React escapes output; CORS empty by default in production (UI is same-origin) |
| Container escape / lateral movement | Non-root users (uid 10001, nginx-unprivileged), no secrets in images, backend not published on public ports, read-only data mount locally |
| Supply chain | Pinned Python dependencies, `package-lock.json`; CI runs `pip-audit --strict`, `npm audit --audit-level=high`, gitleaks, Trivy (fails on fixable critical) |
| Secrets in the repository | `.env*` gitignored, `.env.example` only; CI gitleaks scan; deploy credentials only in GitHub environment secrets |

## Operator checklist

- Generate the admin token with `secrets.token_urlsafe(32)`, store it in a password manager, rotate it if it is
  ever pasted anywhere shared. Prefer `VOYAGEIQ_WRITE_ACCESS=disabled` when nobody needs to edit shared zones.
- Keep `.env` mode `600`, owned by the deploy user.
- SSH: keys only, restrict port 22 to known IPs, dedicated deploy key for GitHub Actions, verified
  `known_hosts`.
- Required reviewers on the GitHub `production` environment.
- Keep `VOYAGEIQ_ENABLE_DEBUG_ENDPOINTS=false` and `VOYAGEIQ_GRAPH_BUILD_ON_START=false` in production.

## Known gaps (accepted for this deployment size)

- Rate limits are per process and in memory: they reset on restart and are not shared between replicas. A
  distributed attacker with many IPs can still saturate a single instance (it degrades to `503 ENGINE_BUSY`,
  it does not crash). Use a CDN/WAF with rate limiting (e.g. Cloudflare) in front for stronger protection.
- A single shared operator token, not per-user accounts or an audit trail of who used it (zone changes are
  recorded as events, without identity).
- The optional Open-Meteo integration sends route coordinates to a third party when enabled.
- The Python image runs on Debian slim; base-image CVEs without fixes are reported but not blocking.
