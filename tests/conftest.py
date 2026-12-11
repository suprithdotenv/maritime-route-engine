"""Real-data tests (everything outside tests/unit) need the OSM water polygons in data/.
They are skipped, with a reason, when the dataset is absent so the fast suite still runs anywhere."""
import pytest

from app.core.config import settings


def pytest_collection_modifyitems(config, items):
    have_data = settings.shapefile_path.exists() or settings.parquet_cache_path.exists()
    if have_data:
        return
    skip = pytest.mark.skip(reason="OSM water polygon dataset not present in data/ (see README)")
    for item in items:
        if "/tests/unit/" not in str(item.fspath):
            item.add_marker(skip)
