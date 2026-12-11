import logging
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app.api.errors import install_error_handlers
from app.api.routes import router
from app.api.v1.router import router as v1_router
from app.api.v1.environment import router as v1_environment_router
from app.api.v1.vessels import router as v1_vessels_router
from app.api.v1.voyages import router as v1_voyages_router
from app.core.config import settings
from app.db.base import get_database
from app.geo.data_loader import data_loader
from app.geo.spatial_index import spatial_index
from app.routing.global_graph import global_graph

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("voyageiq")


def _preload():
    """Load water polygons, spatial index and ocean graph. Readiness is reported by /api/v1/health."""
    t0 = time.time()
    try:
        data_loader.load()
        spatial_index.initialize()
        global_graph.load_or_build()
        logger.info(f"Routing engine ready in {time.time() - t0:.1f}s.")
    except Exception:
        logger.exception("Routing engine failed to initialise; /api/v1/health will report not_ready.")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Initializing VoyageIQ Maritime Routing Engine...")
    get_database().upgrade()
    mode = settings.preload_mode
    if mode == "blocking":
        _preload()
    elif mode == "background":
        # The process answers health checks while the graph loads; routing endpoints return ENGINE_NOT_READY.
        threading.Thread(target=_preload, name="engine-preload", daemon=True).start()
    yield
    logger.info("Shutting down VoyageIQ Maritime Routing Engine...")


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description=(
        "Maritime route planning engine: validated candidate routes, exclusion zones, mandatory waypoints and "
        "rerouting. Decision support only; not for navigation."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "X-Request-ID", "X-Actor"],
)


_RID_OK = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


@app.middleware("http")
async def request_context(request: Request, call_next):
    supplied = request.headers.get("X-Request-ID", "")[:64]
    rid = supplied if _RID_OK.match(supplied) else uuid.uuid4().hex   # no log-field injection (QA-015)
    request.state.request_id = rid
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > settings.max_body_bytes:   # QA-011
        return JSONResponse(status_code=413, headers={"X-Request-ID": rid}, content={"error": {
            "code": "PAYLOAD_TOO_LARGE", "message": f"Request body exceeds {settings.max_body_bytes} bytes.",
            "details": {}, "request_id": rid}})
    t0 = time.time()
    response = await call_next(request)
    response.headers["X-Request-ID"] = rid
    logger.info("request_id=%s method=%s path=%s status=%s duration_ms=%.1f",
                rid, request.method, request.url.path, response.status_code, (time.time() - t0) * 1000)
    return response


install_error_handlers(app)

# Versioned API
app.include_router(v1_router)
app.include_router(v1_environment_router)
app.include_router(v1_vessels_router)
app.include_router(v1_voyages_router)
# Legacy MVP routes, mounted at both root and /api prefix (kept for backward compatibility)
app.include_router(router)
app.include_router(router, prefix="/api")

# Static frontend assets mount
frontend_dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if (frontend_dist / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="assets")

    @app.get("/ui", response_class=FileResponse)
    async def get_ui():
        """Serve the VoyageIQ planning workspace."""
        return FileResponse(frontend_dist / "index.html")

    @app.get("/map", response_class=RedirectResponse)
    async def redirect_map():
        """Redirect /map to /ui."""
        return RedirectResponse(url="/ui")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="127.0.0.1", port=8000, reload=False)
