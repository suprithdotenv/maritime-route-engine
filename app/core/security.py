"""Request-level access control and abuse protection shared by all routers."""
from __future__ import annotations

import hmac

from fastapi import Request

from app.api.errors import ApiError
from app.core.config import settings
from app.core.ratelimit import RateLimitExceeded, SlidingWindowLimiter

route_limiter = SlidingWindowLimiter("route computation", lambda: settings.route_rate_limit_per_minute)
write_limiter = SlidingWindowLimiter("write requests", lambda: settings.write_rate_limit_per_minute)
api_limiter = SlidingWindowLimiter("API requests", lambda: settings.api_rate_limit_per_minute)


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _limited(limiter: SlidingWindowLimiter, request: Request, message: str) -> None:
    try:
        limiter.check(client_ip(request))
    except RateLimitExceeded as e:
        raise ApiError(429, "RATE_LIMITED", message.format(limit=e.limit),
                       {"retry_after_s": e.retry_after_s, "scope": e.scope}) from None


def has_admin_token(request: Request) -> bool:
    token = settings.admin_token
    auth = request.headers.get("Authorization", "")
    if not token or not auth.startswith("Bearer "):
        return False
    return hmac.compare_digest(auth[7:].strip().encode(), token.encode())


def require_write_access(request: Request) -> None:
    """Dependency for endpoints that change shared server-side records (zones, vessels, voyages).

    Exclusion zones apply to every user's routes, so on a public deployment anonymous visitors must not be
    able to create, change or delete them (VOYAGEIQ_WRITE_ACCESS=token). Visitors can still apply their own
    zones per request (`constraints.inline_zones`) and evaluate with an inline vessel.
    """
    mode = settings.write_access
    if mode == "disabled":
        raise ApiError(403, "WRITES_DISABLED", "This deployment is read-only: shared records cannot be changed. "
                       "Use inline zones and inline vessels in your requests instead.")
    if mode == "token" and not has_admin_token(request):
        raise ApiError(401 if "Authorization" not in request.headers else 403, "WRITE_ACCESS_REQUIRED",
                       "Changing shared records requires an operator token. Anonymous users can apply their own "
                       "exclusion zones per request (constraints.inline_zones) instead.")
    _limited(write_limiter, request, "Write requests are limited to {limit} per minute.")
