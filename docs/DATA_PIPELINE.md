# Data pipeline

The routing engine needs four runtime artifacts. They are **built offline**, **published once** to object
storage, and **fetched and verified** by each server. A production server never builds them: if they are
missing or corrupt it stays up, reports why on `/api/v1/health`, and serves no routes.

| File | Size | What it is |
|---|---|---|
| `water_polygons.parquet` | 1,222.9 MB | 53,324 OSM water polygons (EPSG:4326, GeoParquet, WKB) |
| `global_graph.pickle` | 0.6 MB | Ocean graph: 3,141 nodes, 10,853 edges, curated passage corridors (repaired to stay in water) |
| `global_graph.manifest.json` | 3 KB | Graph metadata: algorithm version, dataset fingerprint, build time |
| `port_connectors.json` | 3 KB | Precomputed water paths from catalogue ports to the graph (optional, speeds up cold routes) |
| `artifacts.manifest.json` | 1 KB | Dataset version, source and licence, size and SHA-256 of each file above |

All live in `$VOYAGEIQ_DATA_DIR/cache/` (`./data/cache` locally, `/data/cache` in the container).

## Commands

All commands: `python -m scripts.data_pipeline <command>` (inside the image:
`docker compose exec backend python -m scripts.data_pipeline <command>`).

| Command | Purpose |
|---|---|
| `download-source [--url U] [--force] [--keep-zip]` | Download and extract the OSM *water-polygons-split-4326* shapefile (911 MB zip, Dec 2026) into `data/`. The zip is checked for path traversal before extraction. |
| `build --dataset-version V [--rebuild-parquet] [--rebuild-graph] [--skip-connectors]` | Shapefile → GeoParquet (once), build the ocean graph, precompute port connectors, write `artifacts.manifest.json`. Existing outputs are reused unless a `--rebuild-*` flag is given. |
| `verify [--quick]` | Check every artifact against the manifest (size + SHA-256; `--quick` = sizes only). ~1 s with a warm page cache. Exit code 1 on any mismatch. |
| `fetch [--base-url U] [--force] [--quick] [--timeout S] [--allow-http]` | Install a published dataset from `$VOYAGEIQ_DATA_BASE_URL`. See below. |
| `status` | Show the data directory, manifest version and whether the server can start without building. |

## Building a new dataset version

Run on a workstation or CI runner with **≥ 16 GB RAM** (the shapefile → parquet conversion goes through GeoPandas;
serving needs much less). Timings measured here (16 GB laptop): graph build from the parquet is seconds when
cached; precomputing the 25 port connectors took **213 s**. The full shapefile conversion was not re-timed in
this review.

```bash
python -m scripts.data_pipeline download-source --force
python -m scripts.data_pipeline build --dataset-version osm-water-polygons-split-4326-$(date +%Y%m%d) \
    --rebuild-parquet --rebuild-graph
python -m scripts.data_pipeline verify
pytest tests            # real-data suites must pass against the new build before publishing
```

Use a new `--dataset-version` for every build and publish it under its own prefix; never overwrite a published
prefix (servers that are running keep a consistent set, and rolling back is a config change).

## Publishing

Upload the five files to a **versioned prefix** in any HTTPS object store (Cloudflare R2, Hetzner Object
Storage, S3, Backblaze B2 …). The data is derived from OpenStreetMap (ODbL), so a public-read bucket is fine;
keep the attribution in the manifest. Example with rclone (configure the remote yourself; no credentials are
stored in this repository):

```bash
V=osm-water-polygons-split-4326-20261211
rclone copy data/cache r2:voyageiq-data/voyageiq/$V \
  --include 'water_polygons.parquet' --include 'global_graph.pickle' \
  --include 'global_graph.manifest.json' --include 'port_connectors.json' \
  --include 'artifacts.manifest.json' --s3-no-check-bucket
curl -fsSI https://<public-bucket-host>/voyageiq/$V/artifacts.manifest.json   # must return 200
```

Then set `VOYAGEIQ_DATA_BASE_URL=https://<public-bucket-host>/voyageiq/$V` on the servers.

## Fetching (what servers do)

`docker/entrypoint.sh` runs `fetch --quick` before starting the API when `VOYAGEIQ_DATA_BASE_URL` is set
(`VOYAGEIQ_FETCH_VERIFY_FULL=true` re-hashes everything on every start instead):

1. Download `artifacts.manifest.json`; reject it if it is invalid, lists any file outside the known set, or
   (when `VOYAGEIQ_DATA_MANIFEST_SHA256` / `--manifest-sha256` is set) does not match the pinned hash.
2. For each file: skip if already present with the right size (`--quick`) or hash; otherwise download to
   `<name>.part`, check size and SHA-256, then atomically rename. A failed or interrupted download never
   leaves a partially installed dataset, and the previous files stay in place until the new ones verify.
3. Write the manifest last.
4. HTTPS is required for every request, including redirects (`--allow-http` exists for local testing only).
   Verified downloads are staged as `<name>.staged` and reused by the next attempt if a later file fails.
5. The entrypoint retries three times (0/10/30 s). If storage stays unreachable but an installed dataset
   passes `verify --quick`, the API starts with it and logs a warning; otherwise it starts not-ready and
   `/api/v1/health` explains why.

At startup the server then:
- loads the parquet (streaming, ~4.5 s, ~3.5 GB RSS) and checks CRS, polygon count
  (`VOYAGEIQ_MIN_WATER_POLYGONS`, default 10,000) and geometry types;
- verifies the graph pickle's SHA-256 against the manifest **before unpickling it**
  (`VOYAGEIQ_VERIFY_ARTIFACTS=graph`, the production default; `full` also hashes the parquet, ~1–3 s);
- checks the graph's algorithm version and dataset fingerprint against the loaded polygons;
- loads `port_connectors.json` if present and matching (otherwise logs a warning and continues).

Any failure leaves the API up with `/api/v1/health` → `503` and a reason code:

| Reason code | Meaning | Fix |
|---|---|---|
| `WATER_POLYGONS_MISSING` | No parquet in the data dir | Set `VOYAGEIQ_DATA_BASE_URL` / run `fetch` |
| `WATER_POLYGONS_UNREADABLE`, `WATER_POLYGONS_INVALID` | Corrupt or wrong file | `fetch --force` |
| `ARTIFACT_MANIFEST_MISSING`, `ARTIFACT_MANIFEST_INVALID` | No/invalid manifest while verification is on | `fetch` (or rebuild locally) |
| `ARTIFACT_CORRUPT`, `ARTIFACT_MISSING` | Checksum or size mismatch | `fetch --force` |
| `GRAPH_CACHE_MISSING`, `GRAPH_CACHE_CORRUPT`, `GRAPH_CACHE_STALE` | Graph absent, unreadable, or built for another dataset/algorithm | Publish a matching build; never enable `VOYAGEIQ_GRAPH_BUILD_ON_START` in production |
| `OUT_OF_MEMORY` | Host too small | ≥ 6 GB for the container, 8 GB host |

Server file paths appear only in logs, never in API responses.

## Development conveniences

In development (`VOYAGEIQ_ENV=development`) the server may build the parquet from the shapefile
(`VOYAGEIQ_ALLOW_SHAPEFILE_FALLBACK`) and the graph (`VOYAGEIQ_GRAPH_BUILD_ON_START`) itself, and verification
defaults to `off`, so `uvicorn app.main:app` works straight after `download-source`. Without a manifest a dev
server simply skips verification.

## When the graph algorithm changes

`GRAPH_ALGORITHM_VERSION` (`app/routing/global_graph.py`) is stored in the graph manifest. Bump it whenever a
code change alters graph construction; servers then refuse the old pickle (`GRAPH_CACHE_STALE`) instead of
routing on an inconsistent graph, and precomputed connectors from the old version are ignored. Rebuild and
publish a new dataset version before deploying such a change.
