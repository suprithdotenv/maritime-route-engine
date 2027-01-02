"""python -m voyageiq_ml: run the service on VOYAGEIQ_ML_HOST:PORT (default 127.0.0.1:8100)."""
import os

os.environ.setdefault("OMP_NUM_THREADS", "4")     # before numpy and scikit-learn load

import uvicorn  # noqa: E402

from .api import create_app  # noqa: E402

if __name__ == "__main__":
    uvicorn.run(create_app(), host=os.environ.get("VOYAGEIQ_ML_HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8100")),
                log_config=None, access_log=False, server_header=False, timeout_graceful_shutdown=10)
