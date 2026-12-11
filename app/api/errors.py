"""Structured API errors: {"error": {"code", "message", "details"}} for /api/v1; legacy routes keep FastAPI defaults."""
import logging
from typing import Any, Dict, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException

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
    if rid:
        body["error"]["request_id"] = rid
        headers["X-Request-ID"] = rid
    return JSONResponse(status_code=status, content=body, headers=headers)


def _is_v1(request: Request) -> bool:
    return request.url.path.startswith(V1_PREFIXES)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(request: Request, exc: ApiError):
        return _envelope(exc.status_code, exc.code, exc.message, exc.details, request)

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
        code = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED", 429: "RATE_LIMITED"}.get(exc.status_code, "HTTP_ERROR")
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
