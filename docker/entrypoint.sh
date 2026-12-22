#!/bin/sh
# Container entrypoint: make sure the data artifacts are present, then exec the API server (PID 1, so SIGTERM
# reaches uvicorn and in-flight requests finish within --timeout-graceful-shutdown).
set -eu

if [ "$#" -gt 0 ]; then
  exec "$@"          # e.g. `docker run ... python -m scripts.data_pipeline status`
fi

fetch() {
  # --quick: files already present with the manifest's size are kept (the API still verifies the graph's
  # SHA-256 before unpickling it). Set VOYAGEIQ_FETCH_VERIFY_FULL=true to re-hash everything on start.
  if [ "${VOYAGEIQ_FETCH_VERIFY_FULL:-false}" = "true" ]; then
    python -m scripts.data_pipeline fetch
  else
    python -m scripts.data_pipeline fetch --quick
  fi
}

if [ -n "${VOYAGEIQ_DATA_BASE_URL:-}" ]; then
  echo "[entrypoint] Ensuring data artifacts from object storage are installed in ${VOYAGEIQ_DATA_DIR} ..."
  ok=false
  for delay in 0 10 30; do
    sleep "$delay"
    if fetch; then ok=true; break; fi
    echo "[entrypoint] Fetch failed; retrying."
  done
  if [ "$ok" = false ]; then
    # Object storage unreachable or broken: an already installed, consistent dataset is good enough to serve
    # (the server re-verifies the graph checksum at startup). Without one, start anyway: the API reports the
    # reason on /api/v1/health instead of restart-looping; verified downloads are kept for the next attempt.
    if python -m scripts.data_pipeline verify --quick; then
      echo "[entrypoint] WARNING: could not reach ${VOYAGEIQ_DATA_BASE_URL}; serving the installed dataset."
    else
      echo "[entrypoint] ERROR: no usable dataset and object storage unreachable; the API will report not ready."
    fi
  fi
fi

exec uvicorn app.main:app \
  --host 0.0.0.0 --port "${PORT:-8000}" \
  --workers 1 \
  --proxy-headers --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-127.0.0.1}" \
  --timeout-keep-alive 5 \
  --timeout-graceful-shutdown 30 \
  --no-server-header
