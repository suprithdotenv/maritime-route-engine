# VoyageIQ ML service. Internal only: it has no authentication, so do not publish its port.
FROM python:3.12-slim-bookworm AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /build
COPY requirements.txt .
RUN python -m venv /opt/venv && /opt/venv/bin/pip install -r requirements.txt

FROM python:3.12-slim-bookworm AS runtime
LABEL org.opencontainers.image.title="voyageiq-ml" \
      org.opencontainers.image.description="VoyageIQ risk and fuel prediction (synthetic training data, not validated)" \
      org.opencontainers.image.source="https://github.com/suprithdotenv/maritime-route-engine"
RUN groupadd --system --gid 10001 voyageiq && useradd --system --uid 10001 --gid voyageiq --no-create-home voyageiq
COPY --from=build /opt/venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VOYAGEIQ_ENV=production \
    VOYAGEIQ_ML_HOST=0.0.0.0 \
    PORT=8100 \
    OMP_NUM_THREADS=4 \
    MALLOC_ARENA_MAX=2
WORKDIR /app
# Code and models are owned by root and read-only for the runtime user.
COPY voyageiq_ml ./voyageiq_ml
COPY artifacts ./artifacts
RUN chmod -R a-w,a+rX /app && python -c "from voyageiq_ml.artifacts import load_bundle; load_bundle()"
USER voyageiq
EXPOSE 8100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import os,sys,urllib.request as u; sys.exit(u.urlopen('http://127.0.0.1:'+os.environ.get('PORT','8100')+'/v1/health', timeout=4).status != 200)"
CMD ["python", "-m", "voyageiq_ml"]
