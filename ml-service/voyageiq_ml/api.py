"""FastAPI application. Internal service: it has no authentication and must not be exposed publicly."""
from __future__ import annotations

import logging
import os
import re
import threading
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException as FastAPIHTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from . import SERVICE_NAME, __version__, logs
from .artifacts import DEFAULT_DIR, load_bundle
from .predict import predict
from .schemas import PredictRequest, PredictResponse

log = logging.getLogger("voyageiq_ml")
_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_CODES = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED", 413: "PAYLOAD_TOO_LARGE"}


def error(status: int, code: str, message: str, details: dict | None = None) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message, "details": details or {},
                                   "request_id": logs.request_id_var.get()}}, status_code=status)


class _BodyTooLarge(FastAPIHTTPException):
    """An HTTPException, because FastAPI turns any other error raised while reading the body into a 400."""

    def __init__(self):
        super().__init__(413, "The request body is too large.")


class RequestMiddleware:
    """Request id, body limit (also for chunked bodies), last-resort error envelope and one log line per request."""

    def __init__(self, app, max_body_bytes: int):
        self.app, self.max_body_bytes = app, max_body_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        given = headers.get(b"x-request-id", b"").decode("latin-1")
        request_id = given if _REQUEST_ID.match(given) else uuid.uuid4().hex
        token = logs.request_id_var.set(request_id)
        started, status, received = time.perf_counter(), 0, 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > self.max_body_bytes:
                raise _BodyTooLarge
            return message

        async def tagged_send(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                message["headers"] = [*message.get("headers", []), (b"x-request-id", request_id.encode())]
            await send(message)

        try:
            length = headers.get(b"content-length", b"0")
            if length.isdigit() and int(length) > self.max_body_bytes:
                raise _BodyTooLarge
            await self.app(scope, limited_receive, tagged_send)
        except _BodyTooLarge:
            if not status:
                await error(413, "PAYLOAD_TOO_LARGE", f"The request body is larger than {self.max_body_bytes} bytes.")(
                    scope, receive, tagged_send)
        except Exception:
            log.exception("unhandled error")
            if not status:
                await error(500, "INTERNAL_ERROR", "The prediction could not be completed.")(scope, receive, tagged_send)
        finally:
            quiet = scope["path"] in ("/v1/live", "/v1/health") and status < 400
            log.log(logging.DEBUG if quiet else logging.INFO, "request",
                    extra={"method": scope["method"], "path": scope["path"], "status": status,
                           "duration_ms": round((time.perf_counter() - started) * 1000, 1)})
            logs.request_id_var.reset(token)


def create_app(artifact_dir=None, production: bool | None = None, max_body_bytes: int | None = None) -> FastAPI:
    logs.configure(os.environ.get("VOYAGEIQ_ML_LOG_LEVEL", "INFO"))
    if production is None:
        production = os.environ.get("VOYAGEIQ_ENV", "development") == "production"
    directory = artifact_dir or os.environ.get("VOYAGEIQ_ML_ARTIFACT_DIR") or DEFAULT_DIR
    limit = max_body_bytes or int(os.environ.get("VOYAGEIQ_ML_MAX_BODY_BYTES", "4000000"))
    # Each prediction already uses several threads, so only a few run at once.
    slots = threading.BoundedSemaphore(int(os.environ.get("VOYAGEIQ_ML_MAX_CONCURRENCY", "2")))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            app.state.bundle = load_bundle(directory)
            log.info("models loaded", extra={"digest": app.state.bundle.manifest["prediction_digest"]})
        except Exception:                # stay up and report 503, so the cause is visible in health and logs
            log.exception("models could not be loaded")
        yield

    docs = {"docs_url": None, "redoc_url": None, "openapi_url": None} if production else {"docs_url": "/docs"}
    app = FastAPI(title=SERVICE_NAME, version=__version__, lifespan=lifespan, **docs)
    app.state.bundle = None
    app.add_middleware(RequestMiddleware, max_body_bytes=limit)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError):
        problems = [{"field": ".".join(str(p) for p in e["loc"] if p != "body"), "problem": e["msg"]}
                    for e in exc.errors()[:20]]
        return error(400, "VALIDATION_ERROR", "The request is not valid.", {"errors": problems})

    @app.exception_handler(HTTPException)
    async def _http(_: Request, exc: HTTPException):
        return error(exc.status_code, _CODES.get(exc.status_code, "HTTP_ERROR"), str(exc.detail))

    def not_ready():
        return error(503, "MODEL_NOT_READY", "The prediction models are not loaded.")

    @app.get("/v1/live")
    def live():
        return {"status": "ok", "service": SERVICE_NAME, "version": __version__}

    @app.get("/v1/health")
    def health():
        bundle = app.state.bundle
        if bundle is None:
            return not_ready()
        return {"status": "ok", "service": SERVICE_NAME, "version": __version__,
                "models": {k: {"version": v["version"], "sha256": v["sha256"]} for k, v in bundle.manifest["models"].items()}}

    @app.get("/v1/models")
    def models():
        return not_ready() if app.state.bundle is None else app.state.bundle.cards

    @app.post("/v1/predict", response_model=PredictResponse)
    def predict_routes(request: PredictRequest):
        if app.state.bundle is None:
            return not_ready()
        started = time.perf_counter()
        with slots:
            result = predict(app.state.bundle, request)
        log.info("predicted", extra={"routes": len(request.routes), "segments": sum(len(r.segments) for r in request.routes),
                                     "predict_ms": round((time.perf_counter() - started) * 1000, 1)})
        return JSONResponse(result)        # already in contract shape; tests check it against PredictResponse

    return app
