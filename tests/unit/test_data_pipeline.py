"""scripts/data_pipeline.py fetch/verify against a local HTTP server (no network, no real dataset)."""
import functools
import http.server
import json
import threading

import pytest

from app.core.config import settings
from app.geo import artifacts
from scripts import data_pipeline


@pytest.fixture
def served(tmp_path):
    remote = tmp_path / "remote"
    remote.mkdir()
    files = {"water_polygons.parquet": b"P" * 5000, "global_graph.pickle": b"G" * 300,
             "global_graph.manifest.json": b'{"x": 1}'}
    for n, b in files.items():
        (remote / n).write_bytes(b)
    manifest = artifacts.build_manifest(remote, "test-v1", {"url": "local"})
    (remote / artifacts.MANIFEST_NAME).write_text(json.dumps(manifest))
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(remote))
    handler.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield remote, f"http://127.0.0.1:{srv.server_address[1]}", manifest
    srv.shutdown()


@pytest.fixture
def local_cache(tmp_path, monkeypatch):
    cache = tmp_path / "data" / "cache"
    monkeypatch.setattr(settings, "cache_dir", cache)
    monkeypatch.setattr(settings, "artifact_manifest_path", cache / artifacts.MANIFEST_NAME)
    return cache


def test_fetch_installs_and_verifies(served, local_cache):
    remote, url, manifest = served
    assert data_pipeline.main(["fetch", "--base-url", url, "--allow-http"]) == 0
    for n in manifest["files"]:
        assert (local_cache / n).read_bytes() == (remote / n).read_bytes()
    assert data_pipeline.main(["verify"]) == 0
    assert data_pipeline.main(["fetch", "--base-url", url, "--allow-http"]) == 0   # idempotent
    (local_cache / "global_graph.pickle").write_bytes(b"X" * 300)
    assert data_pipeline.main(["verify"]) == 1
    assert data_pipeline.main(["verify", "--quick"]) == 0                           # same size


def test_fetch_rejects_corrupted_download(served, local_cache):
    remote, url, _ = served
    (remote / "global_graph.pickle").write_bytes(b"H" * 300)   # same size, wrong content
    with pytest.raises(SystemExit) as e:
        data_pipeline.main(["fetch", "--base-url", url, "--allow-http"])
    assert "SHA-256" in str(e.value)
    assert not (local_cache / "global_graph.pickle").exists()
    assert not (local_cache / artifacts.MANIFEST_NAME).exists()
    assert not list(local_cache.glob("*.part"))


def test_fetch_rejects_unexpected_file_names_and_http(served, local_cache):
    remote, url, manifest = served
    manifest["files"]["../../evil.sh"] = {"size": 1, "sha256": "0" * 64}
    (remote / artifacts.MANIFEST_NAME).write_text(json.dumps(manifest))
    with pytest.raises(SystemExit) as e:
        data_pipeline.main(["fetch", "--base-url", url, "--allow-http"])
    assert "unexpected files" in str(e.value)
    with pytest.raises(SystemExit) as e:
        data_pipeline.main(["fetch", "--base-url", url])
    assert "non-HTTPS" in str(e.value)


def test_failed_update_leaves_installed_version_untouched(served, local_cache):
    remote, url, _ = served
    assert data_pipeline.main(["fetch", "--base-url", url, "--allow-http"]) == 0
    installed = {p.name: p.read_bytes() for p in local_cache.iterdir()}
    # Publish v2: the parquet changes (downloads fine), the graph's bytes do not match the v2 manifest.
    (remote / "water_polygons.parquet").write_bytes(b"Q" * 6000)
    (remote / "global_graph.pickle").write_bytes(b"N" * 301)
    v2 = artifacts.build_manifest(remote, "test-v2", {"url": "local"})
    (remote / artifacts.MANIFEST_NAME).write_text(json.dumps(v2))
    (remote / "global_graph.pickle").write_bytes(b"C" * 301)          # corrupted in transit/storage
    with pytest.raises(SystemExit):
        data_pipeline.main(["fetch", "--base-url", url, "--allow-http"])
    current = {p.name: p.read_bytes() for p in local_cache.iterdir() if not p.name.endswith(".staged")}
    assert current == installed
    assert data_pipeline.main(["verify"]) == 0
    # The verified parquet download was kept for the next attempt; once the bucket is fixed it is reused.
    assert (local_cache / "water_polygons.parquet.staged").exists()
    (remote / "global_graph.pickle").write_bytes(b"N" * 301)
    assert data_pipeline.main(["fetch", "--base-url", url, "--allow-http"]) == 0
    assert (local_cache / "water_polygons.parquet").read_bytes() == b"Q" * 6000
    assert not list(local_cache.glob("*.staged"))
    assert data_pipeline.main(["verify"]) == 0


def test_manifest_pin(served, local_cache):
    remote, url, _ = served
    good = artifacts.sha256_file(remote / artifacts.MANIFEST_NAME)
    with pytest.raises(SystemExit) as e:
        data_pipeline.main(["fetch", "--base-url", url, "--allow-http", "--manifest-sha256", "0" * 64])
    assert "does not match" in str(e.value)
    assert not (local_cache / "water_polygons.parquet").exists()
    assert data_pipeline.main(["fetch", "--base-url", url, "--allow-http", "--manifest-sha256", good]) == 0


def test_download_refuses_plain_http_requests_including_redirects(tmp_path):
    with pytest.raises(SystemExit) as e:
        data_pipeline._download("http://127.0.0.1:9/x", tmp_path / "x", require_https=True)
    assert "non-HTTPS" in str(e.value)
