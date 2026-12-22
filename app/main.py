import logging
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app.core.config import settings
from app.core.logging import configure_logging, request_id_var

configure_logging(settings.log_level, settings.log_format)

from app.api.errors import install_error_handlers  # noqa: E402  (logging must be configured first)
from app.api.routes import router  # noqa: E402
from app.api.v1.environment import router as v1_environment_router  # noqa: E402
from app.api.v1.router import router as v1_router  # noqa: E402
from app.api.v1.vessels import router as v1_vessels_router  # noqa: E402
from app.api.v1.voyages import router as v1_voyages_router  # noqa: E402
from app.core.ratelimit import RateLimitExceeded  # noqa: E402
from app.core.security import api_limiter, client_ip  # noqa: E402
from app.core.status import engine_status  # noqa: E402
from app.db.base import get_database  # noqa: E402
from app.geo.artifacts import ArtifactError  # noqa: E402
from app.geo.data_loader import data_loader  # noqa: E402
from app.geo.spatial_index import spatial_index  # noqa: E402
from app.routing.engine import compute_gate  # noqa: E402
from app.routing.global_graph import global_graph  # noqa: E402
from app.services.maintenance import prune_route_sets  # noqa: E402

logger = logging.getLogger("voyageiq")


def _preload():
    """Load water polygons, spatial index and ocean graph. Readiness is reported by /api/v1/health."""
    t0 = time.time()
    engine_status.set("loading")
    try:
        data_loader.load()
        spatial_index.initialize()
        compute_gate.add_exit_hook(spatial_index.relieve_memory)     # bounded memory (PRI-003)
        global_graph.load_or_build()
        _load_port_connectors()
        engine_status.set("ready")
        logger.info(f"Routing engine ready in {time.time() - t0:.1f}s.")
    except ArtifactError as e:
        engine_status.set("failed", e.code)
        logger.error(f"Routing engine failed to initialise [{e.code}]: {e}")
    except MemoryError:
        engine_status.set("failed", "OUT_OF_MEMORY")
        logger.exception("Routing engine ran out of memory while loading the dataset.")
    except Exception:
        engine_status.set("failed", "ENGINE_INIT_FAILED")
        logger.exception("Routing engine failed to initialise; /api/v1/health will report not_ready.")


def _load_port_connectors():
    """Optional precomputed harbour connectors (scripts/data_pipeline.py build). Failure only costs speed."""
    import json

    from app.geo.artifacts import load_manifest, verify_file
    from app.routing.engine import route_engine

    path = settings.port_connectors_path
    if not path.exists():
        logger.info("No precomputed port connectors; first routes from sheltered harbours will be slower.")
        return
    try:
        if settings.verify_artifacts != "off":
            manifest = load_manifest(settings.artifact_manifest_path)
            if manifest is None or path.name not in manifest["files"]:
                logger.warning("Port connectors are not listed in the artifact manifest; not loading them.")
                return
            verify_file(path.parent, manifest, path.name)
        n = route_engine.import_connectors(json.loads(path.read_text()))
        logger.info(f"Loaded {n} precomputed port connectors.")
    except Exception as e:
        logger.warning(f"Could not load port connectors ({type(e).__name__}: {e}); continuing without them.")


def _housekeeping(stop: threading.Event):
    """Route-set retention sweep at startup and then every 10 minutes."""
    while True:
        try:
            db = get_database()
            with db.SessionLocal() as s:
                prune_route_sets(s, settings.route_set_retention_hours, max_rows=settings.route_set_max_rows)
        except Exception:
            logger.exception("Route-set retention sweep failed")
        if stop.wait(600):
            return


@asynccontextmanager
async def lifespan(app: FastAPI):
    problems = settings.problems()
    if problems:
        for p in problems:
            logger.critical(f"Configuration error: {p}")
        raise RuntimeError("Invalid configuration; refusing to start. See the log lines above.")
    logger.info(f"Initializing VoyageIQ Maritime Routing Engine {settings.app_version} "
                f"(env={settings.environment}, write_access={settings.write_access}, preload={settings.preload_mode})")
    get_database().upgrade()
    stop = threading.Event()
    threading.Thread(target=_housekeeping, args=(stop,), name="housekeeping", daemon=True).start()
    mode = settings.preload_mode
    if mode == "blocking":
        _preload()
    elif mode == "background":
        # The process answers health checks while the graph loads; routing endpoints return ENGINE_NOT_READY.
        threading.Thread(target=_preload, name="engine-preload", daemon=True).start()
    yield
    stop.set()
    logger.info("Shutting down VoyageIQ Maritime Routing Engine...")


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description=(
        "Maritime route planning engine: validated candidate routes, exclusion zones, mandatory waypoints and "
        "rerouting. Decision support only; NOT for navigation. Routes avoid land in OpenStreetMap coastline "
        "data but ignore depth, vessel draft, weather, traffic separation schemes and legal restrictions."
    ),
    lifespan=lifespan,
    docs_url="/docs" if settings.enable_api_docs else None,
    redoc_url="/redoc" if settings.enable_api_docs else None,
    openapi_url="/openapi.json" if settings.enable_api_docs else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "X-Request-ID", "X-Actor", "Authorization"],
    expose_headers=["X-Request-ID", "Retry-After"],
    max_age=600,
)


class PayloadTooLarge(HTTPException):
    def __init__(self, max_bytes: int):
        super().__init__(status_code=413, detail=f"Request body exceeds {max_bytes} bytes.")


class BodySizeLimit:
    """Reject request bodies over the limit, including chunked bodies without Content-Length (QA-011).

    The exception surfaces while the endpoint reads its body; FastAPI re-raises HTTPExceptions from body
    parsing, so the normal error handlers turn it into a 413 envelope.
    """

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise PayloadTooLarge(self.max_bytes)
            return message

        await self.app(scope, limited_receive, send)


app.add_middleware(BodySizeLimit, max_bytes=settings.max_body_bytes)

_RID_OK = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
    "Cross-Origin-Opener-Policy": "same-origin",
}
# Only for the bundled UI page; /docs loads Swagger UI from a CDN and keeps its own defaults.
_UI_CSP = ("default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; "
           "script-src 'self'; connect-src 'self' https://commons.wikimedia.org https://graph.mapillary.com; "
           "font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
_NO_GENERAL_LIMIT = ("/api/v1/health", "/api/v1/live", "/health")


@app.middleware("http")
async def request_context(request: Request, call_next):
    supplied = request.headers.get("X-Request-ID", "")[:64]
    rid = supplied if _RID_OK.match(supplied) else uuid.uuid4().hex   # no log-field injection (QA-015)
    request.state.request_id = rid
    token = request_id_var.set(rid)
    try:
        length = request.headers.get("content-length")
        if length and length.isdigit() and int(length) > settings.max_body_bytes:   # QA-011 (fast path)
            return JSONResponse(status_code=413, headers={"X-Request-ID": rid, **_SECURITY_HEADERS}, content={"error": {
                "code": "PAYLOAD_TOO_LARGE", "message": f"Request body exceeds {settings.max_body_bytes} bytes.",
                "details": {}, "request_id": rid}})
        path = request.url.path
        if path.startswith("/api") and path not in _NO_GENERAL_LIMIT and request.method != "OPTIONS":
            try:
                api_limiter.check(client_ip(request))
            except RateLimitExceeded as e:
                return JSONResponse(status_code=429, headers={"X-Request-ID": rid, "Retry-After": str(e.retry_after_s),
                                                              **_SECURITY_HEADERS},
                                    content={"error": {"code": "RATE_LIMITED",
                                                       "message": f"Too many requests: {e.limit} per minute.",
                                                       "details": {"retry_after_s": e.retry_after_s, "scope": e.scope},
                                                       "request_id": rid}})
        t0 = time.perf_counter()
        response = await call_next(request)
        response.headers["X-Request-ID"] = rid
        for k, v in _SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        if path == "/ui":
            response.headers["Content-Security-Policy"] = _UI_CSP
        logger.info("request method=%s path=%s status=%s duration_ms=%.1f client=%s",
                    request.method, path, response.status_code, (time.perf_counter() - t0) * 1000,
                    client_ip(request))
        return response
    finally:
        request_id_var.reset(token)


install_error_handlers(app)

# Versioned API
app.include_router(v1_router)
app.include_router(v1_environment_router)
app.include_router(v1_vessels_router)
app.include_router(v1_voyages_router)
# Legacy MVP routes, mounted at both root and /api prefix (kept for backward compatibility)
app.include_router(router)
app.include_router(router, prefix="/api")

# Bundled frontend (optional; the separately deployable frontend image is the production path)
frontend_dist = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if settings.serve_frontend and (frontend_dist / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="assets")

    @app.get("/ui", response_class=FileResponse, include_in_schema=False)
    async def get_ui():
        """Serve the VoyageIQ planning workspace."""
        return FileResponse(frontend_dist / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/map", response_class=RedirectResponse, include_in_schema=False)
    async def redirect_map():
        """Redirect /map to /ui."""
        return RedirectResponse(url="/ui")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="127.0.0.1", port=8000, reload=False)
