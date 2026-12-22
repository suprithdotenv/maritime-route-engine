# VoyageIQ API (FastAPI + routing engine). The ~1.2 GB dataset is NOT baked into the image: it is mounted at
# /data or fetched into a persistent volume from VOYAGEIQ_DATA_BASE_URL at startup (see docs/DATA_PIPELINE.md).
FROM python:3.12-slim-bookworm AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /build
COPY requirements.txt .
RUN python -m venv /opt/venv && /opt/venv/bin/pip install -r requirements.txt

FROM python:3.12-slim-bookworm AS runtime
LABEL org.opencontainers.image.title="voyageiq-api" \
      org.opencontainers.image.description="VoyageIQ maritime route planning API (decision support, not for navigation)" \
      org.opencontainers.image.source="https://github.com/suprithdotenv/maritime-route-engine"
RUN groupadd --system --gid 10001 voyageiq && useradd --system --uid 10001 --gid voyageiq --home /app voyageiq \
    && mkdir -p /data/cache /state && chown -R voyageiq:voyageiq /data /state
COPY --from=build /opt/venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VOYAGEIQ_ENV=production \
    VOYAGEIQ_DATA_DIR=/data \
    VOYAGEIQ_STATE_DIR=/state \
    VOYAGEIQ_SERVE_FRONTEND=false \
    PORT=8000 \
    FORWARDED_ALLOW_IPS=127.0.0.1 \
    MALLOC_ARENA_MAX=2
WORKDIR /app
# Code is owned by root and read-only for the runtime user: a compromised process cannot modify the app.
# Only /data (artifacts) and /state (SQLite) are writable.
COPY app ./app
COPY alembic ./alembic
COPY alembic.ini ./
COPY scripts/__init__.py scripts/data_pipeline.py scripts/benchmark.py ./scripts/
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/voyageiq-entrypoint
RUN chmod -R a-w,a+rX /app
USER voyageiq
EXPOSE 8000
VOLUME ["/data", "/state"]
# Liveness only: the process answers while the dataset loads. Readiness is GET /api/v1/health (503 until ready).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import os,urllib.request,sys; sys.exit(0 if urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/api/v1/live', timeout=4).status == 200 else 1)"
ENTRYPOINT ["voyageiq-entrypoint"]
