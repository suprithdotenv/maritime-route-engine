"""Settings from the environment. Unsafe production settings stop the start-up."""
import os
from dataclasses import dataclass, field


def _list(name: str) -> tuple[str, ...]:
    return tuple(x.strip() for x in os.environ.get(name, "").split(",") if x.strip())


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


@dataclass(frozen=True)
class Settings:
    env: str = field(default_factory=lambda: _env("PLATFORM_ENV", "production"))
    database_url: str = field(default_factory=lambda: _env("PLATFORM_DATABASE_URL", "sqlite:///platform.db"))
    jwt_secret: str = field(default_factory=lambda: _env("PLATFORM_JWT_SECRET"))
    route_engine_url: str = field(default_factory=lambda: _env("ROUTE_ENGINE_URL", "http://localhost:8000"))
    ml_service_url: str = field(default_factory=lambda: _env("ML_SERVICE_URL", "http://localhost:8100"))
    cookie_secure: bool = field(default_factory=lambda: _env("PLATFORM_COOKIE_SECURE", "true").lower() != "false")
    allowed_origins: tuple[str, ...] = field(default_factory=lambda: _list("PLATFORM_ALLOWED_ORIGINS"))
    admin_email: str = field(default_factory=lambda: _env("PLATFORM_ADMIN_EMAIL"))
    admin_password: str = field(default_factory=lambda: os.environ.get("PLATFORM_ADMIN_PASSWORD", ""))
    monitor_interval_min: int = field(default_factory=lambda: int(_env("PLATFORM_MONITOR_INTERVAL_MIN", "60")))
    access_ttl_s: int = 15 * 60
    refresh_ttl_s: int = 14 * 86400
    family_ttl_s: int = 90 * 86400
    auth_per_ip: int = 40              # per 10 minutes
    login_per_account: int = 8         # per 15 minutes
    login_account_ceiling: int = 100   # per 15 minutes, over all addresses
    plans_per_minute: int = 6
    rescores_per_minute: int = 30
    max_concurrent_plans: int = 8
    max_body_bytes: int = 256 * 1024

    def problems(self) -> list[str]:
        out = []
        if len(self.jwt_secret.encode()) < 32:
            out.append("PLATFORM_JWT_SECRET must have at least 32 bytes.")
        if self.admin_password and len(self.admin_password) < 12:
            out.append("PLATFORM_ADMIN_PASSWORD must have at least 12 characters.")
        if self.env == "production" and self.database_url.startswith("sqlite"):
            out.append("PLATFORM_DATABASE_URL must point to PostgreSQL in production.")
        return out


settings = Settings()
