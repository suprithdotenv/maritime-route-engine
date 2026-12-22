"""Real-data tests (everything outside tests/unit) need the OSM water polygons in data/.
They are skipped, with a reason, when the dataset is absent so the fast suite still runs anywhere."""
import os

# Abuse limits are exercised by dedicated tests that set them explicitly; keep them out of the way elsewhere.
os.environ.setdefault("VOYAGEIQ_API_RATE_LIMIT_PER_MINUTE", "0")
os.environ.setdefault("VOYAGEIQ_WRITE_RATE_LIMIT_PER_MINUTE", "0")
os.environ.setdefault("VOYAGEIQ_ROUTE_CLIENT_COMPUTE_SECONDS_PER_10MIN", "0")

import pytest  # noqa: E402

from app.core.config import settings  # noqa: E402


def pytest_collection_modifyitems(config, items):
    have_data = settings.shapefile_path.exists() or settings.parquet_cache_path.exists()
    if have_data:
        return
    skip = pytest.mark.skip(reason="OSM water polygon dataset not present in data/ (see README)")
    for item in items:
        if "/tests/unit/" not in str(item.fspath):
            item.add_marker(skip)
