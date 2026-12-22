"""Application settings, read once from environment variables at import time.

Every variable is optional and defaults to a safe local-development value. `VOYAGEIQ_ENV=production` switches
several defaults to production-safe values (see `Settings.problems()`, which fails startup on unsafe
production configuration). The full list, with explanations, is in `.env.example` and docs/DEPLOYMENT.md.
"""
import os
from pathlib import Path
from typing import List, Optional

from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent.parent.parent


def _env(name: str, default: str) -> str:
    v = os.environ.get(name)
    return default if v is None or v.strip() == "" else v.strip()


def _env_int(name: str, default: int) -> int:
    try:
        return int(_env(name, str(default)))
    except ValueError:
        raise ValueError(f"Environment variable {name} must be an integer.") from None


def _env_float(name: str, default: float) -> float:
    try:
        return float(_env(name, str(default)))
    except ValueError:
        raise ValueError(f"Environment variable {name} must be a number.") from None


def _env_bool(name: str, default: bool) -> bool:
    v = _env(name, "1" if default else "0").lower()
    if v in ("1", "true", "yes", "on"):
        return True
    if v in ("0", "false", "no", "off"):
        return False
    raise ValueError(f"Environment variable {name} must be a boolean (true/false).")


ENVIRONMENT = _env("VOYAGEIQ_ENV", "development").lower()
IS_PRODUCTION = ENVIRONMENT == "production"

DATA_DIR = Path(_env("VOYAGEIQ_DATA_DIR", str(BASE_DIR / "data")))
SHAPEFILE_DIR = DATA_DIR / "water-polygons-split-4326"
SHAPEFILE_PATH = SHAPEFILE_DIR / "water_polygons.shp"
CACHE_DIR = DATA_DIR / "cache"
PARQUET_CACHE_PATH = CACHE_DIR / "water_polygons.parquet"
GLOBAL_GRAPH_CACHE_PATH = CACHE_DIR / "global_graph.pickle"
ARTIFACT_MANIFEST_PATH = CACHE_DIR / "artifacts.manifest.json"
PORT_CONNECTORS_PATH = CACHE_DIR / "port_connectors.json"
STATE_DIR = Path(_env("VOYAGEIQ_STATE_DIR", str(DATA_DIR)))

DEV_CORS = ("http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000,"
            "http://localhost:8000,http://localhost:8080")


class Settings(BaseModel):
    app_name: str = "VoyageIQ — Maritime Routing Engine"
    app_version: str = "1.1.0"
    environment: str = ENVIRONMENT
    base_dir: Path = BASE_DIR
    data_dir: Path = DATA_DIR
    shapefile_path: Path = SHAPEFILE_PATH
    cache_dir: Path = CACHE_DIR
    parquet_cache_path: Path = PARQUET_CACHE_PATH
    global_graph_cache_path: Path = GLOBAL_GRAPH_CACHE_PATH
    artifact_manifest_path: Path = ARTIFACT_MANIFEST_PATH
    port_connectors_path: Path = PORT_CONNECTORS_PATH

    # Routing settings (algorithm parameters; changing them invalidates the graph cache via its manifest)
    global_grid_step_deg: float = 3.5  # coarse grid for global connectivity
    corridor_buffer_km: float = 200.0  # corridor buffer width around coarse route
    refinement_grid_step_deg: float = 1.0  # finer grid inside corridor
    max_refinement_levels: int = 3
    edge_validation_step_km: float = 15.0  # step size when checking line points against water
    port_snap_radius_deg: float = 0.5  # search radius to snap dock coordinate to water (~55km)

    # ---------------------------------------------------------------- data lifecycle
    # Build the ocean graph at startup when the cache is missing/stale. Building takes minutes and writes to
    # the data directory, so production defaults to False: run `python -m scripts.data_pipeline build` instead.
    graph_build_on_start: bool = Field(default_factory=lambda: _env_bool(
        "VOYAGEIQ_GRAPH_BUILD_ON_START", not IS_PRODUCTION))
    # Read the original shapefile (and write the parquet cache) when the parquet is missing.
    allow_shapefile_fallback: bool = Field(default_factory=lambda: _env_bool(
        "VOYAGEIQ_ALLOW_SHAPEFILE_FALLBACK", not IS_PRODUCTION))
    # Verify artifact checksums against artifacts.manifest.json at startup: off | graph | full
    # ("graph" hashes the small graph pickle before unpickling it; "full" also hashes the 1.2 GB parquet).
    verify_artifacts: str = Field(default_factory=lambda: _env(
        "VOYAGEIQ_VERIFY_ARTIFACTS", "graph" if IS_PRODUCTION else "off").lower())
    preload_mode: str = Field(default_factory=lambda: _env(
        "VOYAGEIQ_PRELOAD", "background" if IS_PRODUCTION else "blocking"))  # blocking|background|off

    # ---------------------------------------------------------------- platform
    database_url: str = Field(default_factory=lambda: _env(
        "VOYAGEIQ_DATABASE_URL", f"sqlite:///{STATE_DIR / 'voyageiq.db'}"))
    cors_origins: List[str] = Field(default_factory=lambda: [o.strip() for o in _env(
        "VOYAGEIQ_CORS_ORIGINS", "" if IS_PRODUCTION else DEV_CORS).split(",") if o.strip()])
    log_level: str = Field(default_factory=lambda: _env("VOYAGEIQ_LOG_LEVEL", "INFO").upper())
    log_format: str = Field(default_factory=lambda: _env(
        "VOYAGEIQ_LOG_FORMAT", "json" if IS_PRODUCTION else "text").lower())  # text | json
    # Interactive docs reveal the full API surface; opt in on public deployments (PRI-016).
    enable_api_docs: bool = Field(default_factory=lambda: _env_bool("VOYAGEIQ_ENABLE_API_DOCS", not IS_PRODUCTION))
    enable_debug_endpoints: bool = Field(default_factory=lambda: _env_bool(
        "VOYAGEIQ_ENABLE_DEBUG_ENDPOINTS", not IS_PRODUCTION))
    serve_frontend: bool = Field(default_factory=lambda: _env_bool("VOYAGEIQ_SERVE_FRONTEND", True))

    # ---------------------------------------------------------------- abuse protection
    route_rate_limit_per_minute: int = Field(default_factory=lambda: _env_int(
        "VOYAGEIQ_ROUTE_RATE_LIMIT_PER_MINUTE", 30))
    api_rate_limit_per_minute: int = Field(default_factory=lambda: _env_int(
        "VOYAGEIQ_API_RATE_LIMIT_PER_MINUTE", 600))
    write_rate_limit_per_minute: int = Field(default_factory=lambda: _env_int(
        "VOYAGEIQ_WRITE_RATE_LIMIT_PER_MINUTE", 60))
    # Who may create/modify shared server-side records (exclusion zones, vessels, voyages):
    #   open     anyone (local development, trusted networks)
    #   token    only requests carrying `Authorization: Bearer <VOYAGEIQ_ADMIN_TOKEN>`
    #   disabled nobody (read-only deployment)
    # Anonymous users of a public deployment keep their own zones/vessels in the browser and send them inline.
    write_access: str = Field(default_factory=lambda: _env(
        "VOYAGEIQ_WRITE_ACCESS", "token" if IS_PRODUCTION else "open").lower())
    admin_token: Optional[str] = Field(default_factory=lambda: os.environ.get("VOYAGEIQ_ADMIN_TOKEN") or None,
                                       repr=False)
    # Route computations share one in-process spatial index whose prepared GEOS geometries are not safe for
    # concurrent use (they crash the process), so computations are serialised through a gate.
    route_queue_max: int = Field(default_factory=lambda: _env_int("VOYAGEIQ_ROUTE_QUEUE_MAX", 8))
    # Longer than the compute budget, so a request queued behind one maximal computation still gets served.
    route_queue_timeout_s: float = Field(default_factory=lambda: _env_float("VOYAGEIQ_ROUTE_QUEUE_TIMEOUT_S", 75.0))
    # Per-client fair share of the serialised engine: computations in flight or queued, and compute seconds
    # used per 10 minutes (0 disables either limit).
    route_client_concurrency: int = Field(default_factory=lambda: _env_int("VOYAGEIQ_ROUTE_CLIENT_CONCURRENCY", 1))
    route_client_compute_s_per_10min: float = Field(
        default_factory=lambda: _env_float("VOYAGEIQ_ROUTE_CLIENT_COMPUTE_SECONDS_PER_10MIN", 120.0))
    # Cold harbour water-path searches for one point give up after this long (PORT_NOT_CONNECTABLE).
    # Reset GEOS prepared-geometry indexes when the API process exceeds this RSS (0 = never). Keep it ~1 GB
    # below the container memory limit.
    prepared_reset_rss_mb: float = Field(default_factory=lambda: _env_float("VOYAGEIQ_PREPARED_RESET_RSS_MB", 5000.0))
    connector_search_budget_s: float = Field(
        default_factory=lambda: _env_float("VOYAGEIQ_CONNECTOR_SEARCH_BUDGET_S", 30.0))
    route_compute_budget_s: float = Field(default_factory=lambda: _env_float("VOYAGEIQ_ROUTE_COMPUTE_BUDGET_S", 60.0))
    max_waypoints: int = 10
    max_body_bytes: int = Field(default_factory=lambda: _env_int("VOYAGEIQ_MAX_BODY_BYTES", 2 * 1024 * 1024))
    max_validate_points: int = 20000
    # Hard cap on stored route sets (oldest unreferenced pruned every 10 min); ~20 KB-170 KB each.
    route_set_max_rows: int = Field(default_factory=lambda: _env_int("VOYAGEIQ_ROUTE_SET_MAX_ROWS", 20000))
    route_set_retention_hours: float = Field(default_factory=lambda: _env_float(
        "VOYAGEIQ_ROUTE_SET_RETENTION_HOURS", 72.0))

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    def problems(self) -> List[str]:
        """Configuration errors that must stop the process from starting."""
        out = []
        if self.environment not in ("development", "production", "test"):
            out.append("VOYAGEIQ_ENV must be development, production or test.")
        if self.write_access not in ("open", "token", "disabled"):
            out.append("VOYAGEIQ_WRITE_ACCESS must be open, token or disabled.")
        if self.write_access == "token" and (not self.admin_token or len(self.admin_token) < 24):
            out.append("VOYAGEIQ_WRITE_ACCESS=token requires VOYAGEIQ_ADMIN_TOKEN of at least 24 characters "
                       "(generate one with: python -c 'import secrets; print(secrets.token_urlsafe(32))').")
        if self.verify_artifacts not in ("off", "graph", "full"):
            out.append("VOYAGEIQ_VERIFY_ARTIFACTS must be off, graph or full.")
        if self.preload_mode not in ("blocking", "background", "off"):
            out.append("VOYAGEIQ_PRELOAD must be blocking, background or off.")
        if self.log_format not in ("text", "json"):
            out.append("VOYAGEIQ_LOG_FORMAT must be text or json.")
        if self.route_queue_max < 0 or self.route_queue_timeout_s <= 0 or self.route_compute_budget_s <= 0:
            out.append("Route queue/budget settings must be positive.")
        if self.is_production:
            if "*" in self.cors_origins:
                out.append("VOYAGEIQ_CORS_ORIGINS must list explicit origins in production, not '*'.")
            if self.write_access == "open":
                out.append("VOYAGEIQ_WRITE_ACCESS=open is not allowed in production: anonymous users could "
                           "change exclusion zones that apply to every user. Use token or disabled.")
        return out


settings = Settings()
