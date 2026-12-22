"""Versioned runtime data artifacts and their integrity manifest.

The routing engine needs three files in the cache directory (VOYAGEIQ_DATA_DIR/cache):

    water_polygons.parquet       OSM water polygons (GeoParquet, ~1.2 GB)
    global_graph.pickle          prebuilt ocean graph (~0.6 MB)
    global_graph.manifest.json   inputs the graph was built from (algorithm version, dataset fingerprint, ...)
    port_connectors.json         optional: precomputed harbour water paths for catalogue ports (first-request speed)

`artifacts.manifest.json` records the dataset version and the size and SHA-256 of each file. It is written by
`scripts/data_pipeline.py build`, published next to the files in object storage, checked by
`scripts/data_pipeline.py fetch/verify`, and checked at startup before the graph pickle is unpickled
(VOYAGEIQ_VERIFY_ARTIFACTS). Pickle executes code when loaded, so an unverified pickle is never loaded when
verification is on.
"""
from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Dict, Iterable, List, Optional

MANIFEST_FORMAT = 1
MANIFEST_NAME = "artifacts.manifest.json"
REQUIRED_FILES = ("water_polygons.parquet", "global_graph.pickle", "global_graph.manifest.json")
# Precomputed harbour connectors for catalogue ports (JSON); optional, only speeds up first requests.
OPTIONAL_FILES = ("port_connectors.json",)
RUNTIME_FILES = REQUIRED_FILES + OPTIONAL_FILES


class ArtifactError(Exception):
    """A runtime data problem. `code` is a stable public reason code; the message (with paths) is for logs."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def sha256_file(path: Path, chunk: int = 8 * 1024 * 1024) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(chunk), b""):
            h.update(block)
    return h.hexdigest()


def build_manifest(cache_dir: Path, dataset_version: str, source: Dict[str, str],
                   files: Iterable[str] = RUNTIME_FILES, extra: Optional[dict] = None) -> dict:
    entries = {}
    for name in files:
        p = cache_dir / name
        if not p.exists() and name in OPTIONAL_FILES:
            continue
        if not p.exists():
            raise ArtifactError("ARTIFACT_MISSING", f"Cannot write manifest: {p} does not exist.")
        entries[name] = {"size": p.stat().st_size, "sha256": sha256_file(p)}
    return {
        "format": MANIFEST_FORMAT,
        "dataset_version": dataset_version,
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": source,
        "files": entries,
        **(extra or {}),
    }


def load_manifest(path: Path) -> Optional[dict]:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError) as e:
        raise ArtifactError("ARTIFACT_MANIFEST_INVALID", f"{path} is not valid JSON: {e}") from None
    if not isinstance(data, dict) or data.get("format") != MANIFEST_FORMAT or not isinstance(data.get("files"), dict):
        raise ArtifactError("ARTIFACT_MANIFEST_INVALID", f"{path} has an unsupported format.")
    return data


def verify_file(cache_dir: Path, manifest: dict, name: str, check_hash: bool = True) -> None:
    entry = manifest["files"].get(name)
    if entry is None:
        raise ArtifactError("ARTIFACT_NOT_IN_MANIFEST", f"{name} is not listed in the artifact manifest.")
    p = cache_dir / name
    if not p.exists():
        raise ArtifactError("ARTIFACT_MISSING", f"{p} is missing.")
    size = p.stat().st_size
    if size != entry["size"]:
        raise ArtifactError("ARTIFACT_CORRUPT", f"{p} has size {size}, manifest says {entry['size']}.")
    if check_hash:
        digest = sha256_file(p)
        if digest != entry["sha256"]:
            raise ArtifactError("ARTIFACT_CORRUPT", f"{p} SHA-256 {digest} does not match the manifest.")


def verify_all(cache_dir: Path, manifest: dict, check_hash: bool = True) -> List[str]:
    """Problems found (empty list when every file in the manifest is present and intact)."""
    problems = []
    for name in manifest["files"]:
        try:
            verify_file(cache_dir, manifest, name, check_hash=check_hash)
        except ArtifactError as e:
            problems.append(f"{e.code}: {e}")
    return problems
