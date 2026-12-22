import ctypes
import gc
import json
import os
import time
import logging
from pathlib import Path
from typing import Tuple
import pyogrio
import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import shapely

from app.core.config import settings
from app.geo.artifacts import ArtifactError, load_manifest, verify_file

logger = logging.getLogger(__name__)


class WaterDataLoader:
    def __init__(
        self,
        shapefile_path: Path = settings.shapefile_path,
        parquet_cache_path: Path = settings.parquet_cache_path
    ):
        self.shapefile_path = Path(shapefile_path)
        self.parquet_cache_path = Path(parquet_cache_path)
        self._geometries: np.ndarray = None
        self._crs: str = "EPSG:4326"
        self._is_loaded: bool = False

    @property
    def is_loaded(self) -> bool:
        return self._is_loaded

    @property
    def geometries(self) -> np.ndarray:
        if self._geometries is None:
            self.load()
        return self._geometries

    @property
    def crs(self) -> str:
        return self._crs

    def load(self) -> np.ndarray:
        """Load water polygon geometries from the parquet cache (or, if allowed, the original shapefile).

        Raises `ArtifactError` with a stable code when the data is missing, unreadable or implausible.
        """
        if self._geometries is not None:
            return self._geometries

        t0 = time.time()
        if self.parquet_cache_path.exists():
            if settings.verify_artifacts == "full":
                manifest = load_manifest(settings.artifact_manifest_path)
                if manifest is None:
                    raise ArtifactError("ARTIFACT_MANIFEST_MISSING",
                                        f"VOYAGEIQ_VERIFY_ARTIFACTS=full but {settings.artifact_manifest_path} "
                                        f"does not exist.")
                verify_file(self.parquet_cache_path.parent, manifest, self.parquet_cache_path.name)
                logger.info(f"Verified water polygon checksum in {time.time() - t0:.1f}s")
            logger.info(f"Loading water polygons from cache: {self.parquet_cache_path}")
            try:
                geoms, self._crs = read_geoparquet_streaming(self.parquet_cache_path)
            except Exception as e:
                raise ArtifactError("WATER_POLYGONS_UNREADABLE",
                                    f"Could not read {self.parquet_cache_path}: {type(e).__name__}: {e}") from e
        elif self.shapefile_path.exists() and settings.allow_shapefile_fallback:
            logger.info(f"Cache not found. Reading original shapefile: {self.shapefile_path}")
            self.parquet_cache_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                gdf = pyogrio.read_dataframe(self.shapefile_path, columns=[])
            except Exception as e:
                raise ArtifactError("WATER_POLYGONS_UNREADABLE",
                                    f"Could not read {self.shapefile_path}: {type(e).__name__}: {e}") from e
            geoms = gdf.geometry.values
            self._crs = str(gdf.crs) if gdf.crs else "EPSG:4326"
            logger.info(f"Read shapefile in {time.time()-t0:.2f}s. Saving parquet cache...")
            try:
                tmp = self.parquet_cache_path.with_suffix(".parquet.tmp")
                gdf.to_parquet(tmp)
                os.replace(tmp, self.parquet_cache_path)       # atomic: never leave a half-written cache
                logger.info(f"Saved cache to {self.parquet_cache_path}")
            except Exception as e:
                logger.warning(f"Could not write cache: {e}")
            del gdf
        else:
            hint = "" if settings.allow_shapefile_fallback else " (shapefile fallback disabled)"
            raise ArtifactError(
                "WATER_POLYGONS_MISSING",
                f"Neither parquet cache ({self.parquet_cache_path}) nor shapefile ({self.shapefile_path}) "
                f"found{hint}. Run: python -m scripts.data_pipeline fetch (or build).")

        self._check(geoms)
        self._geometries = geoms
        logger.info(f"Loaded {len(geoms)} water polygons in {time.time()-t0:.2f}s")
        self._is_loaded = True
        return self._geometries

    def _check(self, geoms) -> None:
        if self._crs.upper() not in ("EPSG:4326", "OGC:CRS84") and "4326" not in self._crs:
            raise ArtifactError("WATER_POLYGONS_INVALID", f"Water polygons use CRS {self._crs}, expected EPSG:4326.")
        n = len(geoms)
        if n < settings_min_polygons():
            raise ArtifactError("WATER_POLYGONS_INVALID",
                                f"Only {n} water polygons were loaded; the dataset looks truncated.")
        sample = geoms[:: max(1, n // 1000)]
        if any(g is None or g.is_empty for g in sample):
            raise ArtifactError("WATER_POLYGONS_INVALID", "The water polygon dataset contains empty geometries.")
        types = {g.geom_type for g in sample}
        if not types <= {"Polygon", "MultiPolygon"}:
            raise ArtifactError("WATER_POLYGONS_INVALID", f"Unexpected geometry types in dataset: {sorted(types)}.")


def read_geoparquet_streaming(path: Path, batch_size: int = 2000) -> Tuple[np.ndarray, str]:
    """Read the geometry column of a GeoParquet file in batches, returning (geometries, crs).

    Equivalent to `geopandas.read_parquet(path).geometry.values` (verified bit-identical on the production
    dataset) but with about half the memory: geopandas reads the whole ~1.2 GB WKB column at once, and the
    Arrow/glibc allocators keep the freed buffers resident (measured 7.0 GB RSS, 7.6 GB peak). Decoding in
    batches and returning freed memory to the OS after each batch gives 3.5 GB RSS and a 3.9 GB peak.
    """
    pf = pq.ParquetFile(path)
    meta = json.loads((pf.schema_arrow.metadata or {}).get(b"geo", b"{}") or b"{}")
    column = meta.get("primary_column", "geometry")
    crs_meta = (meta.get("columns", {}).get(column, {}) or {}).get("crs")
    crs = "EPSG:4326"
    if crs_meta:   # PROJJSON; absent means OGC:CRS84 (lon/lat WGS84) per the GeoParquet spec
        ident = crs_meta.get("id", {}) if isinstance(crs_meta, dict) else {}
        crs = f"{ident.get('authority', '?')}:{ident.get('code', '?')}" if ident else str(crs_meta)[:80]
    parts = []
    pool = pa.default_memory_pool()
    for batch in pf.iter_batches(batch_size=batch_size, columns=[column]):
        parts.append(shapely.from_wkb(batch.column(0).to_numpy(zero_copy_only=False)))
        del batch
        pool.release_unused()
        _malloc_trim()
    geoms = np.concatenate(parts) if parts else np.empty(0, dtype=object)
    del parts
    gc.collect()
    _malloc_trim()
    return geoms, crs


def _malloc_trim() -> None:
    """Return freed heap memory to the OS (glibc only; a no-op elsewhere)."""
    global _LIBC
    if _LIBC is None:
        try:
            _LIBC = ctypes.CDLL("libc.so.6")
        except OSError:
            _LIBC = False
    if _LIBC:
        _LIBC.malloc_trim(0)


_LIBC = None


def settings_min_polygons() -> int:
    """The global split product has ~53k polygons; anything far below that is a truncated download.
    Overridable for small regional test datasets."""
    return int(os.environ.get("VOYAGEIQ_MIN_WATER_POLYGONS", "10000"))


# Singleton instance
data_loader = WaterDataLoader()
