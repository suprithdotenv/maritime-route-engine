"""VoyageIQ platform API: accounts, voyages, explained route plans and monitoring (docs/API_CONTRACTS.md).

Run one worker process: limits, compute slots and the status cache live in memory."""
import json
import logging
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, InterfaceError, OperationalError, SQLAlchemyError
from starlette.exceptions import HTTPException

from . import areas, auth, monitoring, planning, vessels, voyages
from .auth import CurrentUser
from .clients import MlService, RouteEngine, request_id
from .common import ApiError, ComputeGuard, SlidingWindow, iso, new_id, now
from .config import Settings
from .db import Database
from .evaluator import Evaluator

log = logging.getLogger("platform")
PREFIX = "/api/platform/v1"
STATUS_TTL_S = 15


class Edge:
    """Request IDs, a body size limit, safe response headers and one access log line per request."""

    def __init__(self, app, max_body: int):
        self.app, self.max_body = app, max_body

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = {k: v.decode("latin-1") for k, v in scope["headers"]}
        rid = headers.get(b"x-request-id", "")
        rid = rid if re.fullmatch(r"[A-Za-z0-9._-]{1,64}", rid) else new_id()
        request_id.set(rid)
        started, status, sent = time.perf_counter(), 500, False

        async def reply(message):
            nonlocal status, sent
            if message["type"] == "http.response.start":
                sent, status = True, message["status"]
                message["headers"] = [*message.get("headers", []), (b"x-request-id", rid.encode()),
                                      (b"cache-control", b"no-store"), (b"x-content-type-options", b"nosniff")]
            await send(message)

        # Read the body first, so the limit also holds for chunked requests without a length.
        body, more = bytearray(), True
        too_large = headers.get(b"content-length", "0").isdigit() and int(headers.get(b"content-length", 0)) > self.max_body
        while more and not too_large:
            m = await receive()
            if m["type"] != "http.request":
                return
            body += m.get("body", b"")
            more = m.get("more_body", False)
            too_large = len(body) > self.max_body
        try:
            if "\x00" in scope["path"] or b"%00" in scope["query_string"]:
                return await error(404, "NOT_FOUND", "Not found.")(scope, receive, reply)
            if too_large:
                return await error(413, "VALIDATION_ERROR", "The request body is too large.")(scope, receive, reply)
            done = False

            async def replay():
                nonlocal done
                if done:
                    return await receive()
                done = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            await self.app(scope, replay, reply)
        except Exception:
            log.exception("Unhandled error, request %s", rid)
            if not sent:
                await error(500, "INTERNAL", "Something went wrong on our side.")(scope, receive, reply)
        finally:
            log.info(json.dumps({"method": scope["method"], "path": scope["path"], "status": status,
                                 "ms": round((time.perf_counter() - started) * 1000), "requestId": rid}))


def error(status: int, code: str, message: str, details: dict | None = None, retry_after: int | None = None):
    return JSONResponse({"error": {"code": code, "message": message, "details": details or {},
                                   "requestId": request_id.get()}}, status,
                        {"Retry-After": str(retry_after)} if retry_after else None)


def _invalid(_, e: RequestValidationError):
    fields = {}
    for x in e.errors():
        loc = [str(p) for p in x["loc"] if p not in ("body", "query", "path")]
        message = x["msg"].removeprefix("Value error, ")
        # Field names come from the client and may not be encodable.
        name, message = (t.encode("utf-8", "replace").decode() for t in (".".join(loc) or "body", message))
        fields[name] = message[:1].lower() + message[1:]
    first = next(iter(fields.items()))
    return error(400, "VALIDATION_ERROR", f"{first[0]}: {first[1]}.", {"fields": fields})


def _database(_, e: SQLAlchemyError):
    if isinstance(e, IntegrityError):
        return error(409, "CONFLICT", "Something else changed at the same time. Reload and try again.")
    log.error("Database unavailable: %s", type(e).__name__)
    return error(503, "INTERNAL", "The service is temporarily unavailable.", retry_after=5)


def _http(_, e: HTTPException):
    code = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND"}.get(e.status_code, "VALIDATION_ERROR")
    return error(e.status_code, code, "Not found." if e.status_code == 404 else str(e.detail))


class Status:
    """Service states, cached briefly so that polling cannot multiply into the services behind."""

    def __init__(self, db: Database, engine: RouteEngine, ml: MlService):
        self.db, self.engine, self.ml = db, engine, ml
        self._lock, self._at, self._cached = threading.Lock(), -1e9, []

    def database(self) -> tuple[str, str]:
        try:
            with self.db.tx() as s:
                s.execute(text("SELECT 1"))
            return "UP", "Connected"
        except SQLAlchemyError:
            return "DOWN", "No connection"

    def _weather(self) -> tuple[str, str]:
        p = self.engine.weather_provider()
        if p is None:
            return "DOWN", "The route engine did not answer"
        name = p.get("name") or "Provider"
        return ("UP", f"{name} is configured") if p.get("configured") else (
            "DISABLED", "No weather provider is configured")

    def services(self) -> list[dict]:
        with self._lock:
            if time.monotonic() - self._at > STATUS_TTL_S:
                probes = [("database", self.database), ("route-engine", self.engine.health),
                          ("ml-service", self.ml.health), ("weather", self._weather),
                          ("security-feed", lambda: ("DISABLED", areas.NO_FEED + " Curated reference areas are used."))]
                with ThreadPoolExecutor(len(probes)) as pool:
                    results = list(pool.map(lambda p: p[1](), probes))
                t = iso(now())
                self._cached = [{"name": n, "state": st, "detail": d, "checkedAt": t}
                                for (n, _), (st, d) in zip(probes, results)]
                self._at = time.monotonic()
            return self._cached


system = APIRouter()


@system.get("/health")
def health(request: Request):
    """Public and coarse: for deployment checks."""
    states = {s["name"]: s["state"] for s in request.app.state.status.services()}
    return JSONResponse({"status": "ok" if states["database"] == "UP" else "unavailable", "database": states["database"],
                         "mlService": states["ml-service"]}, 200 if states["database"] == "UP" else 503)


@system.get("/security/areas")
def security_areas(_: CurrentUser):
    return {"items": areas.AREAS, "sources": [areas.data_source()]}


@system.get("/system/status")
def system_status(_: CurrentUser, request: Request):
    return {"services": request.app.state.status.services()}


def _background(app: FastAPI, stop: threading.Event):
    purge_at = 0.0
    while not stop.wait(60):
        try:
            app.state.monitor.run_due()
            if time.monotonic() > purge_at:
                app.state.auth.purge()
                purge_at = time.monotonic() + 3600
        except Exception:
            log.exception("Background work failed")


def create_app(settings: Settings | None = None, engine: RouteEngine | None = None, ml: MlService | None = None,
               background: bool = True) -> FastAPI:
    settings = settings or Settings()
    if problems := settings.problems():
        raise SystemExit("Invalid configuration: " + " ".join(problems))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.auth.bootstrap_admin()
        stop = threading.Event()
        if background:
            threading.Thread(target=_background, args=(app, stop), name="background", daemon=True).start()
        yield
        stop.set()

    dev = settings.env != "production"
    app = FastAPI(title="VoyageIQ platform API", version="1.0.0", lifespan=lifespan, redoc_url=None,
                  docs_url="/docs" if dev else None, openapi_url="/openapi.json" if dev else None)
    db = Database(settings.database_url)
    engine, ml = engine or RouteEngine(settings.route_engine_url), ml or MlService(settings.ml_service_url)
    st = app.state
    st.settings, st.db, st.auth = settings, db, auth.Auth(db, settings)
    st.evaluator = Evaluator(engine, ml)
    st.monitor = monitoring.Monitor(db, st.evaluator, settings.monitor_interval_min)
    st.guard = ComputeGuard(settings.plans_per_minute, settings.max_concurrent_plans)
    st.rescores = SlidingWindow(settings.rescores_per_minute, 60)
    st.status = Status(db, engine, ml)
    for r in (auth.auth_router, auth.router, vessels.router, voyages.router, planning.router, monitoring.router, system):
        app.include_router(r, prefix=PREFIX)

    @app.get("/live", include_in_schema=False)
    def live():
        return {"status": "ok"}

    @app.get("/ready", include_in_schema=False)
    def ready():
        up = st.status.database()[0] == "UP"
        return JSONResponse({"status": "ready" if up else "unavailable"}, 200 if up else 503)

    app.add_exception_handler(ApiError, lambda _, e: error(e.status, e.code, e.message, e.details, e.retry_after))
    app.add_exception_handler(RequestValidationError, _invalid)
    app.add_exception_handler(HTTPException, _http)
    for kind in (IntegrityError, OperationalError, InterfaceError):
        app.add_exception_handler(kind, _database)
    app.add_middleware(Edge, max_body=settings.max_body_bytes)
    return app
