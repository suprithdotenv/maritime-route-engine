"""Database engine/session setup (SQLAlchemy 2). SQLite by default; PostgreSQL via VOYAGEIQ_DATABASE_URL."""
import logging
from pathlib import Path
from typing import Iterator, Optional

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import settings

logger = logging.getLogger(__name__)
ALEMBIC_INI = Path(__file__).resolve().parent.parent.parent / "alembic.ini"


class Base(DeclarativeBase):
    pass


def make_engine(url: str) -> Engine:
    kwargs = {"future": True}
    if url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
        path = url.replace("sqlite:///", "", 1)
        if path and path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
    eng = create_engine(url, **kwargs)
    if url.startswith("sqlite"):
        file_db = ":memory:" not in url and url not in ("sqlite://", "sqlite:///")

        @event.listens_for(eng, "connect")
        def _fk_on(dbapi_conn, _):  # enforce FK constraints in SQLite
            dbapi_conn.execute("PRAGMA foreign_keys=ON")
            # Concurrent API threads: wait for a lock instead of failing with "database is locked", and use
            # WAL so readers never block the writer (durable across crashes with synchronous=NORMAL).
            dbapi_conn.execute("PRAGMA busy_timeout=5000")
            if file_db:
                dbapi_conn.execute("PRAGMA journal_mode=WAL")
                dbapi_conn.execute("PRAGMA synchronous=NORMAL")
    return eng


class Database:
    def __init__(self, url: str):
        self.url = url
        self.engine = make_engine(url)
        self.SessionLocal = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

    def upgrade(self) -> None:
        """Apply Alembic migrations up to head (migrations are the schema source of truth)."""
        from alembic import command
        from alembic.config import Config
        cfg = Config(str(ALEMBIC_INI))
        cfg.set_main_option("script_location", str(ALEMBIC_INI.parent / "alembic"))
        cfg.set_main_option("sqlalchemy.url", self.url)
        cfg.attributes["connection"] = None
        command.upgrade(cfg, "head")

    def session(self) -> Iterator[Session]:
        s = self.SessionLocal()
        try:
            yield s
        finally:
            s.close()


_db: Optional[Database] = None


def get_database() -> Database:
    global _db
    if _db is None:
        _db = Database(settings.database_url)
    return _db


def get_session() -> Iterator[Session]:
    yield from get_database().session()
