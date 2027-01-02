import os

os.environ.setdefault("OMP_NUM_THREADS", "4")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from voyageiq_ml.api import create_app  # noqa: E402
from voyageiq_ml.artifacts import load_bundle  # noqa: E402


@pytest.fixture(scope="session")
def bundle():
    return load_bundle()


@pytest.fixture(scope="session")
def client():
    with TestClient(create_app(production=False)) as c:
        yield c
