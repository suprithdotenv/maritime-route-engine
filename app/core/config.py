import os
from pathlib import Path
from typing import List

from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
SHAPEFILE_DIR = DATA_DIR / "water-polygons-split-4326"
SHAPEFILE_PATH = SHAPEFILE_DIR / "water_polygons.shp"
CACHE_DIR = DATA_DIR / "cache"
PARQUET_CACHE_PATH = CACHE_DIR / "water_polygons.parquet"
GLOBAL_GRAPH_CACHE_PATH = CACHE_DIR / "global_graph.pickle"


class Settings(BaseModel):
    app_name: str = "VoyageIQ — Maritime Routing Engine"
    app_version: str = "1.0.0"
    base_dir: Path = BASE_DIR
    data_dir: Path = DATA_DIR
    shapefile_path: Path = SHAPEFILE_PATH
    cache_dir: Path = CACHE_DIR
    parquet_cache_path: Path = PARQUET_CACHE_PATH
    global_graph_cache_path: Path = GLOBAL_GRAPH_CACHE_PATH

    # Routing settings
    global_grid_step_deg: float = 3.5  # coarse grid for global connectivity
    corridor_buffer_km: float = 200.0  # corridor buffer width around coarse route
    refinement_grid_step_deg: float = 1.0  # finer grid inside corridor
    max_refinement_levels: int = 3
    edge_validation_step_km: float = 15.0  # step size when checking line points against water
    port_snap_radius_deg: float = 0.5  # search radius to snap dock coordinate to water (~55km)

    # Platform settings (environment-driven; never hardcode credentials here)
    database_url: str = Field(default_factory=lambda: os.environ.get(
        "VOYAGEIQ_DATABASE_URL", f"sqlite:///{DATA_DIR / 'voyageiq.db'}"))
    cors_origins: List[str] = Field(default_factory=lambda: [o.strip() for o in os.environ.get(
        "VOYAGEIQ_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000,http://localhost:8000").split(",") if o.strip()])
    route_rate_limit_per_minute: int = Field(default_factory=lambda: int(os.environ.get(
        "VOYAGEIQ_ROUTE_RATE_LIMIT_PER_MINUTE", "30")))
    preload_mode: str = Field(default_factory=lambda: os.environ.get("VOYAGEIQ_PRELOAD", "blocking"))  # blocking|background|off
    max_waypoints: int = 10
    max_body_bytes: int = 8 * 1024 * 1024
    max_validate_points: int = 20000


settings = Settings()
