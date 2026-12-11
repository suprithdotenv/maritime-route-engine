"""QA suite fixtures (A6). Synthetic geometry only; no dataset needed.

tests/conftest.py skips everything outside tests/unit/ when the OSM dataset is absent. The QA suite is
dataset-free by design, so the hook below removes that particular skip from tests/qa items.
"""
import os

os.environ.setdefault("VOYAGEIQ_PRELOAD", "off")

import pytest  # noqa: E402
from shapely.geometry import box  # noqa: E402

DATASET_SKIP_REASON = "OSM water polygon dataset not present"


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(config, items):
    for item in items:
        if "/tests/qa/" not in str(item.fspath):
            continue
        item.own_markers = [m for m in item.own_markers
                            if not (m.name == "skip" and DATASET_SKIP_REASON in str(m.kwargs.get("reason", "")))]


# Canal world: open water with two land blocks separated by a 1°-wide equatorial channel ("qa_canal").
# Water is split at x=0 to emulate the split-tile product (seam crossing).
LAND_N = box(-5, 0.5, 5, 25)
LAND_S = box(-5, -25, 5, -0.5)
CANAL_WATER = box(-40, -40, 40, 40).difference(LAND_N).difference(LAND_S)
CANAL_PIECES = [CANAL_WATER.intersection(box(-40, -40, 0, 40)), CANAL_WATER.intersection(box(0, -40, 40, 40))]
CANAL = {"qa_canal": {"name": "QA Canal", "corridor": [(-7, 0), (-4, 0), (0, 0), (4, 0), (7, 0)],
                      "bbox": (-7, -1, 7, 1), "supported": True}}


@pytest.fixture(scope="session")
def canal_world():
    from tests.qa._helpers import make_engine
    si, graph, engine = make_engine(CANAL_PIECES, passages=CANAL)
    return si, graph, engine, CANAL_WATER


@pytest.fixture(scope="module")
def client(canal_world, tmp_path_factory):
    """TestClient on the canal world with an isolated SQLite DB; rate limiting disabled (tested separately)."""
    from fastapi.testclient import TestClient

    import app.db.base as dbbase
    from app.api.v1.router import get_engine, rate_limit
    from app.core.config import settings
    from app.db.base import Database
    from app.main import app

    _, _, engine, _ = canal_world
    old_db, old_limit = dbbase._db, settings.route_rate_limit_per_minute
    dbbase._db = Database(f"sqlite:///{tmp_path_factory.mktemp('qa_db') / 'qa.db'}")
    settings.route_rate_limit_per_minute = 0
    rate_limit._hits.clear()
    app.dependency_overrides[get_engine] = lambda: engine
    with TestClient(app, raise_server_exceptions=False) as c:
        yield c
    app.dependency_overrides.clear()
    dbbase._db = old_db
    settings.route_rate_limit_per_minute = old_limit
    rate_limit._hits.clear()
