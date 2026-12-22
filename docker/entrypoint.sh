#!/bin/sh
# Container entrypoint: make sure the data artifacts are present, then exec the API server (PID 1, so SIGTERM
# reaches uvicorn and in-flight requests finish within --timeout-graceful-shutdown).
set -eu

if [ "$#" -gt 0 ]; then
  exec "$@"          # e.g. `docker run ... python -m scripts.data_pipeline status`
fi

if [ -n "${VOYAGEIQ_DATA_BASE_URL:-}" ]; then
  echo "[entrypoint] Ensuring data artifacts from object storage are installed in ${VOYAGEIQ_DATA_DIR} ..."
  # --quick: files already present with the manifest's size are kept (the API still verifies the graph's
  # SHA-256 before unpickling it). Set VOYAGEIQ_FETCH_VERIFY_FULL=true to re-hash everything on start.
  if [ "${VOYAGEIQ_FETCH_VERIFY_FULL:-false}" = "true" ]; then
    python -m scripts.data_pipeline fetch
  else
    python -m scripts.data_pipeline fetch --quick
  fi
fi

exec uvicorn app.main:app \
  --host 0.0.0.0 --port "${PORT:-8000}" \
  --workers 1 \
  --proxy-headers --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-127.0.0.1}" \
  --timeout-keep-alive 5 \
  --timeout-graceful-shutdown 30 \
  --no-server-header
