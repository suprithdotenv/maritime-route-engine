# Deployment

**Status:** everything needed to deploy is in this repository and has been verified locally (images build,
production-mode stack serves real routes). **Nothing has been deployed to a public host yet** — that needs the
accounts and secrets listed under [What you need to provide](#what-you-need-to-provide).

## Resource requirements (measured)

| | Value | Source |
|---|---|---|
| API memory when ready | 3.5 GB RSS | benchmark, real dataset |
| API memory under sustained load | peak 4.5 GB (benchmark), 5.24 GB (96 varied requests incl. cold coastal points) | soak test; index reset above 5 GB |
| Peak observed | 4.7 GB | benchmark (all scenarios) |
| Startup to ready | 4.5 s (data already on disk) | container log |
| First start | + download of 1.2 GB from object storage | |
| Disk | 1.3 GB data + ~1 GB images + logs/SQLite | |
| CPU | 1 core per concurrent computation (single process uses one) | |

So: **8 GB RAM, 2+ vCPU, 20+ GB disk**. 4 GB hosts are not viable; free tiers (0.5–2 GB) are not viable.
The dataset is **not** baked into the image (a 1.2 GB layer would make every release push/pull 1.2 GB and couple
code releases to data releases); it lives in a volume and is fetched by checksum from object storage.

## Hosting options

Prices are list prices found in December 2026 (not verified on checkout); check the provider before ordering.

| Option | Fit | 8 GB plan, approx. / month | Notes |
|---|---|---|---|
| **Hetzner Cloud CX33** (4 vCPU shared, 8 GB, 80 GB) + object storage | **Recommended** | ~€9 + €0.50 IPv4 | Cheapest that fits. The cost-optimised CX line is sometimes unavailable to order; fallback **CPX32** (~€36). EU/US regions. |
| AWS Lightsail / EC2 (t3.large, 8 GB) | Good | Lightsail 8 GB plan or EC2 on-demand: several times Hetzner | More ops surface (IAM, VPC), good if you already use AWS. |
| Fly.io performance-4x (8 GB) | Works | ~$124–132 + volume | Machines + volumes fit the design (`/data` volume). 8 GB shared-CPU machines are cheaper but share CPU. |
| Render (8 GB web service) | Works, costly | ~$135–175 + disk | Needs a persistent disk for `/data`; zero-downtime deploys would need 2× memory during rollouts. |
| Railway | Works, usage-billed | depends on usage (RAM-hours dominate) | Persistent volume needed; cost scales with the ~4.5 GB always resident. |

Object storage for the dataset (1.2 GB, read a few times per deploy): Cloudflare R2 (free tier covers it, no
egress fees), Hetzner Object Storage, S3 or B2 — any HTTPS URL works.

**Recommendation:** one Hetzner CX33 (or CPX32) VM running `docker-compose.prod.yml` (Caddy + web + api), the
dataset in a public-read R2 or Hetzner bucket, images in GHCR, deploys from GitHub Actions over SSH. Expected
total **≈ €10–40 / month**. It is a single VM: a host failure means downtime until it is replaced (≈ 15 min
with this guide, data re-fetched automatically). That is appropriate for a public demo/decision-support tool;
for an SLA, run two VMs behind a load balancer (each needs its own 8 GB).

Sources: [Hetzner cost-optimised cloud](https://www.hetzner.com/cloud/cost-optimized),
[Hetzner price adjustment](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/),
[Fly.io pricing](https://fly.io/docs/about/pricing/), [Render pricing](https://render.com/pricing).

## What you need to provide

| # | Action (only you can do this) | Used for |
|---|---|---|
| 1 | Object storage bucket with public read, and upload the dataset (DATA_PIPELINE.md → Publishing) | `VOYAGEIQ_DATA_BASE_URL` |
| 2 | A VM (8 GB) with SSH key access | runs the stack |
| 3 | A domain/subdomain, DNS `A` (and `AAAA`) record → VM IP | `DOMAIN`, TLS certificate |
| 4 | Generate an admin token: `python -c 'import secrets; print(secrets.token_urlsafe(32))'` | `VOYAGEIQ_ADMIN_TOKEN` (keep it in a password manager) |
| 5 | GitHub: environment `production` with required reviewers; secrets and variables below | gated deploys |
| 6 | Make the two GHCR packages public **or** `docker login ghcr.io` on the VM with a `read:packages` token | image pulls |
| 7 | Push the branch and tag a release (`git tag v1.1.0 && git push --tags`) | triggers release |

## Step by step (Hetzner + R2 example)

1. **Dataset.** Build or reuse `data/cache` (DATA_PIPELINE.md), upload the five files to
   `https://<bucket-host>/voyageiq/<dataset-version>/`, check `curl -fsSI …/artifacts.manifest.json`.
2. **VM.** Create a CX33 with Ubuntu 24.04 and your SSH key. Firewall: allow 22 (your IP), 80, 443 (TCP) and
   443/UDP (HTTP/3). Then on the VM:
   ```bash
   apt-get update && apt-get -y upgrade && apt-get -y install docker.io docker-compose-v2 git
   fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile \
     && echo '/swapfile none swap sw 0 0' >> /etc/fstab      # headroom for the first dataset load
   adduser --disabled-password --gecos '' deploy && usermod -aG docker deploy
   mkdir -p /opt/voyageiq && chown deploy: /opt/voyageiq
   ```
   (Compose v2.24+ is required for `!override`/`!reset` in the production overlay: `docker compose version`.)
3. **Code and config** (as `deploy`):
   ```bash
   git clone https://github.com/suprithdotenv/maritime-route-engine.git /opt/voyageiq && cd /opt/voyageiq
   cp .env.example .env && chmod 600 .env && $EDITOR .env
   #   DOMAIN, VOYAGEIQ_ADMIN_TOKEN, VOYAGEIQ_DATA_BASE_URL, VOYAGEIQ_CORS_ORIGINS=https://$DOMAIN
   ```
4. **DNS.** Point `DOMAIN` at the VM; wait until `dig +short $DOMAIN` returns its IP (Caddy needs this to get
   a certificate).
5. **Start:**
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
   docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f backend   # dataset download, then "Routing engine ready"
   curl -fsS https://$DOMAIN/api/v1/health
   ```
   Without published images yet, build on the VM instead: add `--build` and set
   `VOYAGEIQ_API_IMAGE=voyageiq-api:local VOYAGEIQ_WEB_IMAGE=voyageiq-web:local` in `.env`.
6. **CI/CD.** In GitHub → Settings → Environments → `production`: add required reviewers. Secrets:
   `DEPLOY_HOST` (VM IP/host), `DEPLOY_USER` (`deploy`), `DEPLOY_SSH_KEY` (a dedicated private key whose public
   key is in `~deploy/.ssh/authorized_keys`), `DEPLOY_KNOWN_HOSTS` (`ssh-keyscan -t ed25519 <host>` output,
   verified against the VM console). Variable: `DOMAIN`. Then a `v*` tag runs CI → pushes images → waits for
   approval → deploys → smoke-tests readiness and one real route.

## Map data and third-party services

The web UI needs no map API key. It uses these public services by default. Each is configurable at image
build time (`docker build --build-arg ...`, see `frontend/.env.example`):

| What | Default host | Terms | Override |
|---|---|---|---|
| Vector tiles and fonts (chart basemap, labels) | `tiles.openfreemap.org` | OpenFreeMap: free, no key, commercial use allowed; attribution "OpenFreeMap © OpenMapTiles, data from OpenStreetMap" (shown on the map) | `VITE_TILES_URL`, `VITE_GLYPHS_URL` (any OpenMapTiles-schema source) |
| Shaded relief (chart basemap) | `tiles.openfreemap.org/natural_earth` | Natural Earth, public domain | served with the tiles |
| Relief and bathymetry imagery (globe, imagery mode) | `gibs.earthdata.nasa.gov` | NASA GIBS Blue Marble; NASA asks for acknowledgement (shown on the map) | none (remove the `imagery` source in `components/maps/style.ts`) |
| Place search | `photon.komoot.io` | Photon (OpenStreetMap data), fair use, no key | `VITE_GEOCODER_URL`; empty disables place search |

The nginx image's Content Security Policy allows exactly these hosts in `connect-src` (`CSP_CONNECT_SRC` in
`frontend/Dockerfile`) and `worker-src 'self' blob:` for MapLibre's worker. If you change a host, update
`CSP_CONNECT_SRC` at runtime (it is an environment variable of the web container). For heavy public traffic,
self-host tiles (e.g. an OpenFreeMap or Protomaps instance) and a Photon instance rather than relying on the
public endpoints' fair-use capacity.

## Updating

- **Code:** tag a release (or run *Release and deploy* manually with "deploy" checked). The API restarts in
  ~5 s (data stays in the volume); during the restart nginx answers 504 (after 5 s) while the old container
  is stopped and 502 while the new one starts — schedule releases accordingly, or run two replicas for
  zero-downtime. If the post-deploy smoke test fails, the workflow redeploys the previous images and commit.
- **Dataset:** publish a new version under a new prefix, change `VOYAGEIQ_DATA_BASE_URL` in `.env`,
  `docker compose … up -d`. The entrypoint downloads and verifies all files before replacing any.
- **Rollback:** automatic when the post-deploy smoke test fails. Manually: redeploy the previous image
  tag (`VOYAGEIQ_API_IMAGE=…:<tag>`; `:latest` is only moved by `v*` tags), or point
  `VOYAGEIQ_DATA_BASE_URL` back to the previous dataset prefix.

## Local production-like run

```bash
docker compose up --build        # uses ./data/cache read-only; UI http://localhost:8080 (localhost only)
```

Locally, shared records are read-only (`VOYAGEIQ_WRITE_ACCESS=disabled`) and the UI listens on 127.0.0.1
only; the API port is not published (use `docker compose exec backend …` to debug). To try operator writes,
set `VOYAGEIQ_WRITE_ACCESS=token` and a 24+ character `VOYAGEIQ_ADMIN_TOKEN` in `.env`. Production
(`docker-compose.prod.yml`) defaults to `token` and refuses to start without `DOMAIN` and
`VOYAGEIQ_DATA_BASE_URL`; the API refuses to start in `token` mode without an admin token.

## Without Docker

```bash
pip install -r requirements.txt
VOYAGEIQ_ENV=production VOYAGEIQ_ADMIN_TOKEN=… VOYAGEIQ_CORS_ORIGINS=https://… \
  python -m scripts.data_pipeline fetch && \
  uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1 --proxy-headers \
  --forwarded-allow-ips 127.0.0.1 --timeout-graceful-shutdown 30
```
Serve `frontend/dist` (built with `npm run build`) from any web server that proxies `/api` to it, or set
`VOYAGEIQ_SERVE_FRONTEND=true` to serve it at `/ui` from the API. Use a process manager (systemd) with
`Restart=on-failure` and `MemoryMax=6G`.
