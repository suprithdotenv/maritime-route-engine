FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
COPY requirements.txt .
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r requirements.txt && pip uninstall -y pip \
    && useradd --system --uid 10001 --no-create-home app
COPY alembic.ini .
COPY migrations migrations
COPY platform_api platform_api
USER app
EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
    CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8081/ready', timeout=4)"]
# One worker: limits and compute slots live in memory. X-Forwarded-For is believed only from FORWARDED_ALLOW_IPS.
CMD ["sh", "-c", "python -m platform_api.migrate && exec uvicorn platform_api.main:create_app --factory --host 0.0.0.0 --port 8081 --proxy-headers --no-access-log"]
