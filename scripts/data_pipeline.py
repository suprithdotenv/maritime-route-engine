"""VoyageIQ data pipeline: produce, publish-ready, fetch and verify the runtime data artifacts.

    python -m scripts.data_pipeline download-source   # OSM water polygons (~900 MB zip) -> data/water-polygons-split-4326
    python -m scripts.data_pipeline build             # shapefile -> parquet, ocean graph, artifacts.manifest.json
    python -m scripts.data_pipeline verify [--quick]  # check data/cache against artifacts.manifest.json
    python -m scripts.data_pipeline fetch             # download artifacts from VOYAGEIQ_DATA_BASE_URL, verify, install
    python -m scripts.data_pipeline status            # what is present, and whether the server could start

Publishing: after `build`, upload the files listed in data/cache/artifacts.manifest.json together with the
manifest itself to one prefix of any object store that serves HTTPS (S3, Cloudflare R2, Backblaze B2, Hetzner
Object Storage, ...), e.g. `rclone copy data/cache remote:bucket/voyageiq/<dataset_version>/`. Point
VOYAGEIQ_DATA_BASE_URL at that prefix. See docs/DATA_PIPELINE.md.

All writes are atomic (temp file + rename) and every downloaded file is checked against the manifest's SHA-256
before it replaces anything, so an interrupted or corrupted transfer never leaves a half-installed dataset.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
import zipfile
from pathlib import Path
from typing import Optional

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.config import settings  # noqa: E402
from app.geo import artifacts  # noqa: E402

SOURCE_URL = "https://osmdata.openstreetmap.de/download/water-polygons-split-4326.zip"
SOURCE_LICENSE = "ODbL 1.0, (c) OpenStreetMap contributors (https://osmdata.openstreetmap.de/data/water-polygons.html)"
USER_AGENT = "VoyageIQ-data-pipeline/1.0"


def log(msg: str) -> None:
    print(f"[data] {msg}", flush=True)


def _download(url: str, dest: Path, expected_sha256: Optional[str] = None, expected_size: Optional[int] = None,
              timeout: float = 60.0, require_https: bool = True) -> None:
    """Stream `url` to `dest` atomically; verify size/sha256 when given. With `require_https`, every request
    including redirect targets must be HTTPS (a redirect to plain HTTP is refused before it is sent)."""
    import hashlib

    import httpx

    def _https_only(request):
        if require_https and request.url.scheme != "https":
            raise SystemExit(f"Refusing a non-HTTPS request (redirect?) to {request.url}")

    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    h = hashlib.sha256()
    size = 0
    t0 = time.time()
    with httpx.Client(timeout=timeout, follow_redirects=True, headers={"User-Agent": USER_AGENT},
                      event_hooks={"request": [_https_only]}) as client, client.stream("GET", url) as r:
        if r.status_code != 200:
            raise SystemExit(f"Download failed: HTTP {r.status_code} for {url}")
        total = int(r.headers.get("content-length", 0)) or expected_size or 0
        last = 0.0
        with open(part, "wb") as f:
            for chunk in r.iter_bytes(1024 * 1024):
                f.write(chunk)
                h.update(chunk)
                size += len(chunk)
                if time.time() - last > 10:
                    pct = f" ({size * 100 // total}%)" if total else ""
                    log(f"  {dest.name}: {size / 1e6:,.0f} MB{pct}")
                    last = time.time()
    if expected_size is not None and size != expected_size:
        part.unlink(missing_ok=True)
        raise SystemExit(f"{dest.name}: got {size} bytes, manifest says {expected_size}. Nothing was installed.")
    if expected_sha256 is not None and h.hexdigest() != expected_sha256:
        part.unlink(missing_ok=True)
        raise SystemExit(f"{dest.name}: SHA-256 mismatch. Nothing was installed.")
    os.replace(part, dest)
    log(f"  {dest.name}: {size / 1e6:,.1f} MB in {time.time() - t0:.0f}s")


# ------------------------------------------------------------------ commands
def cmd_download_source(args) -> int:
    target = settings.shapefile_path.parent
    if settings.shapefile_path.exists() and not args.force:
        log(f"Source shapefile already present at {target} (use --force to re-download).")
        return 0
    zpath = settings.data_dir / "water-polygons-split-4326.zip"
    log(f"Downloading {args.url}")
    _download(args.url, zpath, timeout=120.0)
    log("Extracting...")
    tmp = settings.data_dir / ".extract.tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    with zipfile.ZipFile(zpath) as z:
        for m in z.infolist():                       # refuse path traversal in archive members
            p = (tmp / m.filename).resolve()
            if not str(p).startswith(str(tmp.resolve())):
                raise SystemExit(f"Unsafe path in archive: {m.filename}")
        z.extractall(tmp)
    inner = next(tmp.rglob("water_polygons.shp")).parent
    if target.exists():
        shutil.rmtree(target)
    shutil.move(str(inner), str(target))
    shutil.rmtree(tmp, ignore_errors=True)
    if not args.keep_zip:
        zpath.unlink()
    log(f"Source dataset ready at {target}")
    return 0


def cmd_build(args) -> int:
    from app.geo.data_loader import WaterDataLoader
    from app.geo.spatial_index import SpatialIndex
    from app.routing.global_graph import GlobalRoutingGraph

    cache = settings.cache_dir
    cache.mkdir(parents=True, exist_ok=True)
    parquet = settings.parquet_cache_path
    if args.rebuild_parquet and parquet.exists():
        parquet.unlink()
    if not parquet.exists():
        if not settings.shapefile_path.exists():
            raise SystemExit("No source shapefile; run `download-source` first.")
        log("Converting shapefile to GeoParquet...")
        import pyogrio
        gdf = pyogrio.read_dataframe(settings.shapefile_path, columns=[])
        tmp = parquet.with_suffix(".parquet.tmp")
        gdf.to_parquet(tmp)
        os.replace(tmp, parquet)
        del gdf
    log("Loading water polygons...")
    loader = WaterDataLoader(settings.shapefile_path, parquet)
    loader.load()
    si = SpatialIndex(loader=loader)
    si.initialize()
    graph = GlobalRoutingGraph(cache_path=settings.global_graph_cache_path, spatial=si)
    if args.rebuild_graph:
        for p in (graph.cache_path, graph.manifest_path):
            p.unlink(missing_ok=True)
    t0 = time.time()
    G = graph.load_or_build(allow_build=True)
    stats = graph.manifest.get("build_stats", {})
    log(f"Ocean graph: {G.number_of_nodes()} nodes, {G.number_of_edges()} edges "
        f"({time.time() - t0:.0f}s; components={stats.get('components', '?')}).")
    bad = stats.get("invalid_corridor_edges") or []
    if bad:
        log(f"WARNING: {len(bad)} passage corridor edge(s) could not be validated: {bad}")
    if not args.skip_connectors:
        from app.routing.engine import RouteEngine
        ports = json.loads((Path(__file__).resolve().parent.parent / "app" / "data" / "ports.json").read_text())["ports"]
        # Large and medium harbours only: precomputing all ~3,800 WPI ports would take many hours.
        ports = [p for p in ports if p.get("harbor_size") in ("Large", "Medium") or p.get("aliases")]
        eng = RouteEngine(spatial=si, graph=graph, budget_s=0)
        log(f"Precomputing harbour connectors for {len(ports)} catalogue ports (can take ~10-30 min)...")
        st = eng.warm_connectors([(p["lon"], p["lat"]) for p in ports])
        data = eng.export_connectors()
        tmp = settings.port_connectors_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data))
        os.replace(tmp, settings.port_connectors_path)
        log(f"Port connectors: {st} -> {len(data['entries'])} cached water paths.")
    version = args.dataset_version or f"osm-water-polygons-{time.strftime('%Y%m%d', time.gmtime(parquet.stat().st_mtime))}"
    manifest = artifacts.build_manifest(cache, version, {"url": SOURCE_URL, "license": SOURCE_LICENSE},
                                        extra={"graph": {k: graph.manifest.get(k) for k in (
                                            "algorithm_version", "dataset_fingerprint", "nodes", "edges")}})
    tmp = settings.artifact_manifest_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(manifest, indent=2))
    os.replace(tmp, settings.artifact_manifest_path)
    log(f"Wrote {settings.artifact_manifest_path} (dataset_version={version}).")
    log("Publish: upload these files plus the manifest to your object storage prefix:")
    for name, e in manifest["files"].items():
        log(f"  {name:30s} {e['size'] / 1e6:10,.1f} MB  sha256={e['sha256'][:16]}...")
    return 0


def cmd_verify(args) -> int:
    m = artifacts.load_manifest(settings.artifact_manifest_path)
    if m is None:
        log(f"No manifest at {settings.artifact_manifest_path}; run `build` or `fetch`.")
        return 2
    t0 = time.time()
    problems = artifacts.verify_all(settings.cache_dir, m, check_hash=not args.quick)
    for p in problems:
        log(f"PROBLEM {p}")
    if problems:
        return 1
    log(f"OK: {len(m['files'])} artifacts match dataset_version={m['dataset_version']} "
        f"({'size only' if args.quick else 'size + SHA-256'}, {time.time() - t0:.1f}s).")
    return 0


def cmd_fetch(args) -> int:
    base = (args.base_url or os.environ.get("VOYAGEIQ_DATA_BASE_URL", "")).rstrip("/")
    if not base:
        raise SystemExit("Set VOYAGEIQ_DATA_BASE_URL (or pass --base-url) to the object storage prefix.")
    if not base.startswith("https://") and not args.allow_http:
        raise SystemExit("Refusing a non-HTTPS data URL (pass --allow-http for local testing).")
    cache = settings.cache_dir
    cache.mkdir(parents=True, exist_ok=True)
    log(f"Fetching manifest from {base}/{artifacts.MANIFEST_NAME}")
    staged = cache / (artifacts.MANIFEST_NAME + ".remote")
    https = not args.allow_http
    _download(f"{base}/{artifacts.MANIFEST_NAME}", staged, timeout=args.timeout, require_https=https)
    pin = (args.manifest_sha256 or os.environ.get("VOYAGEIQ_DATA_MANIFEST_SHA256", "")).strip().lower()
    if pin and artifacts.sha256_file(staged) != pin:
        # The manifest carries the checksums every other file is verified against (including the graph pickle,
        # which is unpickled): pinning its hash makes a tampered bucket detectable.
        staged.unlink(missing_ok=True)
        raise SystemExit("Remote manifest does not match VOYAGEIQ_DATA_MANIFEST_SHA256; nothing was installed.")
    try:
        remote = artifacts.load_manifest(staged)
    except artifacts.ArtifactError as e:
        staged.unlink(missing_ok=True)
        raise SystemExit(f"Remote manifest is invalid: {e}")
    unknown = set(remote["files"]) - set(artifacts.RUNTIME_FILES)
    if unknown:                                      # never write arbitrary names from a remote document
        staged.unlink(missing_ok=True)
        raise SystemExit(f"Remote manifest lists unexpected files: {sorted(unknown)}")
    # Download and verify everything into "<name>.staged" first; only when every file has verified are they
    # moved into place (then the manifest, last). A failed or interrupted fetch leaves the installed
    # dataset exactly as it was, never a mix of two versions.
    pending = []
    try:
        for name, entry in remote["files"].items():
            dest = cache / name
            if dest.exists() and dest.stat().st_size == entry["size"] and not args.force:
                if args.quick or artifacts.sha256_file(dest) == entry["sha256"]:
                    log(f"  {name}: up to date")
                    continue
            tmp = cache / (name + ".staged")
            if tmp.exists() and tmp.stat().st_size == entry["size"] and artifacts.sha256_file(tmp) == entry["sha256"]:
                log(f"  {name}: reusing verified download from an earlier attempt")
            else:
                log(f"  {name}: downloading {entry['size'] / 1e6:,.1f} MB")
                _download(f"{base}/{name}", tmp, expected_sha256=entry["sha256"], expected_size=entry["size"],
                          timeout=args.timeout, require_https=https)
            pending.append((tmp, dest))
    except BaseException:
        # Nothing is installed. Fully verified staged files are kept, so a retry does not download them again.
        staged.unlink(missing_ok=True)
        raise
    for tmp, dest in pending:
        os.replace(tmp, dest)
    os.replace(staged, settings.artifact_manifest_path)
    for leftover in cache.glob("*.staged"):          # from an older, abandoned version
        leftover.unlink(missing_ok=True)
    log(f"Installed dataset_version={remote['dataset_version']} into {cache}")
    return 0


def cmd_status(args) -> int:
    m = None
    try:
        m = artifacts.load_manifest(settings.artifact_manifest_path)
    except artifacts.ArtifactError as e:
        log(f"manifest: INVALID ({e})")
    log(f"data dir: {settings.data_dir}")
    log(f"manifest: {'dataset_version=' + m['dataset_version'] if m else 'missing'}")
    for name in artifacts.RUNTIME_FILES:
        p = settings.cache_dir / name
        log(f"  {name:30s} {'%10.1f MB' % (p.stat().st_size / 1e6) if p.exists() else '   missing'}")
    log(f"source shapefile: {'present' if settings.shapefile_path.exists() else 'missing'}")
    ok = m is not None and not artifacts.verify_all(settings.cache_dir, m, check_hash=False)
    log("server can start without building: " + ("yes" if ok else "no"))
    return 0 if ok else 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("download-source", help="download and extract the OSM water polygons")
    p.add_argument("--url", default=SOURCE_URL)
    p.add_argument("--force", action="store_true")
    p.add_argument("--keep-zip", action="store_true")
    p.set_defaults(fn=cmd_download_source)
    p = sub.add_parser("build", help="build parquet + ocean graph + artifact manifest")
    p.add_argument("--dataset-version", default=None)
    p.add_argument("--rebuild-parquet", action="store_true")
    p.add_argument("--rebuild-graph", action="store_true")
    p.add_argument("--skip-connectors", action="store_true", help="do not precompute port connectors")
    p.set_defaults(fn=cmd_build)
    p = sub.add_parser("verify", help="verify local artifacts against the manifest")
    p.add_argument("--quick", action="store_true", help="sizes only, skip SHA-256")
    p.set_defaults(fn=cmd_verify)
    p = sub.add_parser("fetch", help="download artifacts from object storage")
    p.add_argument("--base-url", default=None)
    p.add_argument("--force", action="store_true")
    p.add_argument("--quick", action="store_true", help="trust files whose size already matches")
    p.add_argument("--allow-http", action="store_true")
    p.add_argument("--manifest-sha256", default="", help="expected SHA-256 of the remote manifest "
                   "(default: $VOYAGEIQ_DATA_MANIFEST_SHA256; unset = not pinned)")
    p.add_argument("--timeout", type=float, default=60.0)
    p.set_defaults(fn=cmd_fetch)
    p = sub.add_parser("status", help="report which artifacts are present")
    p.set_defaults(fn=cmd_status)
    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
