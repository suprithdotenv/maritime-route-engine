"""Structured API errors: {"error": {"code", "message", "details"}} for /api/v1; legacy routes keep FastAPI defaults."""
import logging
from typing import Any, Dict, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.concurrency import BudgetExceeded, EngineBusy

logger = logging.getLogger("voyageiq.api")

V1_PREFIXES = ("/api/v1",)


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details or {}


def _envelope(status: int, code: str, message: str, details: Optional[dict] = None, request: Request = None):
    body = {"error": {"code": code, "message": message, "details": details or {}}}
    rid = getattr(getattr(request, "state", None), "request_id", None) if request is not None else None
    headers = {}
    retry = (details or {}).get("retry_after_s")
    if isinstance(retry, int) and status in (429, 503):
        headers["Retry-After"] = str(retry)
    if rid:
        body["error"]["request_id"] = rid
        headers["X-Request-ID"] = rid
    return JSONResponse(status_code=status, content=body, headers=headers)


def _is_v1(request: Request) -> bool:
    return request.url.path.startswith(V1_PREFIXES)


def _legacy(status: int, message: str, details: Optional[dict] = None):
    headers = {}
    retry = (details or {}).get("retry_after_s")
    if isinstance(retry, int):
        headers["Retry-After"] = str(retry)
    return JSONResponse(status_code=status, content={"detail": message}, headers=headers)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(request: Request, exc: ApiError):
        if not _is_v1(request):
            return _legacy(exc.status_code, exc.message, exc.details)
        return _envelope(exc.status_code, exc.code, exc.message, exc.details, request)

    @app.exception_handler(EngineBusy)
    async def _busy(request: Request, exc: EngineBusy):
        logger.warning("Route request turned away: engine busy (retry in %ss)", exc.retry_after_s)
        details = {"retry_after_s": exc.retry_after_s}
        if not _is_v1(request):
            return _legacy(503, str(exc), details)
        return _envelope(503, "ENGINE_BUSY", str(exc), details, request)

    @app.exception_handler(BudgetExceeded)
    async def _budget(request: Request, exc: BudgetExceeded):
        logger.warning("Route computation stopped: %s", exc)
        msg = (f"Computing this route took longer than the server allows ({exc.budget_s:.0f} s). Try refinement "
               f"level 1, fewer alternatives or fewer waypoints, or move points slightly away from the coast.")
        if not _is_v1(request):
            return _legacy(503, msg)
        return _envelope(503, "ROUTE_TIMEOUT", msg, {"stage": exc.stage, "budget_s": exc.budget_s}, request)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        if not _is_v1(request):
            return JSONResponse(status_code=422, content={"detail": _jsonable(exc.errors())})
        return _envelope(422, "VALIDATION_ERROR", "Request body or parameters are invalid.",
                         {"errors": _jsonable(exc.errors())}, request)

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException):
        if not _is_v1(request):
            return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
        code = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED", 413: "PAYLOAD_TOO_LARGE",
                429: "RATE_LIMITED"}.get(exc.status_code, "HTTP_ERROR")
        return _envelope(exc.status_code, code, str(exc.detail), None, request)

    @app.exception_handler(IntegrityError)
    async def _integrity(request: Request, exc: IntegrityError):
        logger.warning("Integrity error on %s", request.url.path)
        return _envelope(409, "CONFLICT", "The request conflicts with existing data.", None, request)

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception):
        logger.exception("Unhandled error on %s", request.url.path)
        return _envelope(500, "INTERNAL_ERROR", "An internal error occurred. See server logs with the request id.",
                         None, request)


def _jsonable(errors):
    out = []
    for e in errors:
        e = dict(e)
        e.pop("ctx", None)
        e.pop("input", None)
        e.pop("url", None)
        out.append(e)
    return out
