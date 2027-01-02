"""Database models. PostgreSQL in production; SQLite works for development and tests."""
from contextlib import contextmanager
from datetime import datetime, timezone

from sqlalchemy import JSON, CheckConstraint, DateTime, ForeignKey, Index, String, Text, create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
from sqlalchemy.types import TypeDecorator

from .common import new_id, now


class Utc(TypeDecorator):
    """Aware UTC datetimes, also on SQLite, which drops the zone."""
    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, v, dialect):
        return None if v is None else v.astimezone(timezone.utc)

    def process_result_value(self, v, dialect):
        return None if v is None else (v.replace(tzinfo=timezone.utc) if v.tzinfo is None else v.astimezone(timezone.utc))


class Base(DeclarativeBase):
    type_annotation_map = {datetime: Utc, dict: JSON, str: Text}


def _id():
    return mapped_column(String(36), primary_key=True, default=new_id)


def _ref(target: str, cascade: bool = True, index: bool = True):
    return mapped_column(String(36), ForeignKey(target, ondelete="CASCADE" if cascade else None), index=index)


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = _id()
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str]
    display_name: Mapped[str]
    role: Mapped[str] = mapped_column(String(16), default="OPERATOR")
    priorities: Mapped[dict]
    created_at: Mapped[datetime] = mapped_column(default=now)


class RefreshToken(Base):
    """Only the SHA-256 of a token is stored. All rotations of one sign-in share a family."""
    __tablename__ = "refresh_tokens"
    id: Mapped[str] = _id()
    user_id: Mapped[str] = _ref("users.id")
    family_id: Mapped[str] = mapped_column(String(36), index=True)
    family_expires_at: Mapped[datetime]
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]


class Vessel(Base):
    __tablename__ = "vessels"
    id: Mapped[str] = _id()
    owner_id: Mapped[str] = _ref("users.id")
    spec: Mapped[dict]                          # the validated VesselInput, camelCase
    created_at: Mapped[datetime] = mapped_column(default=now)
    updated_at: Mapped[datetime] = mapped_column(default=now)


class Voyage(Base):
    __tablename__ = "voyages"
    id: Mapped[str] = _id()
    owner_id: Mapped[str] = _ref("users.id", index=False)
    vessel_id: Mapped[str] = _ref("vessels.id", cascade=False)
    input: Mapped[dict]                         # the validated VoyageInput, camelCase
    status: Mapped[str] = mapped_column(String(16), default="DRAFT")
    # Incremented when a planning input changes, so a plan made from older inputs can never be selected.
    input_version: Mapped[int] = mapped_column(default=1)
    latest_plan_id: Mapped[str | None] = mapped_column(String(36))
    selected_plan_id: Mapped[str | None] = mapped_column(String(36))
    selected_candidate_id: Mapped[str | None] = mapped_column(String(100))
    # Label, distance, risk and fuel of the selected route, so that lists do not load whole plans.
    selected_summary: Mapped[dict | None]
    selected_at: Mapped[datetime | None]
    override_reason: Mapped[str | None]
    started_at: Mapped[datetime | None]
    completed_at: Mapped[datetime | None]
    actual_fuel_t: Mapped[float | None]
    actual_arrival: Mapped[datetime | None]
    monitor_claimed_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(default=now)
    updated_at: Mapped[datetime] = mapped_column(default=now)
    __table_args__ = (
        CheckConstraint("status IN ('DRAFT','PLANNED','ROUTE_SELECTED','ACTIVE','COMPLETED','CANCELLED')", "status"),
        CheckConstraint("status NOT IN ('ROUTE_SELECTED','ACTIVE','COMPLETED') OR selected_candidate_id IS NOT NULL",
                        "selection"),
        Index("voyages_owner", "owner_id", "updated_at"))

    def clear_selection(self):
        self.selected_plan_id = self.selected_candidate_id = self.selected_summary = None
        self.selected_at = self.override_reason = None


class Plan(Base):
    """Immutable: planning again or re-ranking inserts a new row."""
    __tablename__ = "plans"
    id: Mapped[str] = _id()
    voyage_id: Mapped[str] = _ref("voyages.id")
    input_version: Mapped[int]
    inputs: Mapped[dict]
    document: Mapped[dict]
    created_at: Mapped[datetime] = mapped_column(default=now)


@event.listens_for(Plan, "before_update")
def _plans_are_immutable(*_):
    raise RuntimeError("plans are immutable")


class Position(Base):
    __tablename__ = "positions"
    id: Mapped[str] = _id()
    voyage_id: Mapped[str] = _ref("voyages.id", index=False)
    lon: Mapped[float]
    lat: Mapped[float]
    reported_at: Mapped[datetime]
    speed_kn: Mapped[float | None]
    off_route_nm: Mapped[float]
    created_at: Mapped[datetime] = mapped_column(default=now)
    __table_args__ = (Index("positions_voyage", "voyage_id", "reported_at"),)


class Snapshot(Base):
    __tablename__ = "monitoring_snapshots"
    id: Mapped[str] = _id()
    voyage_id: Mapped[str] = _ref("voyages.id", index=False)
    at: Mapped[datetime]
    document: Mapped[dict]
    __table_args__ = (Index("snapshots_voyage", "voyage_id", "at"),)


class Alert(Base):
    __tablename__ = "alerts"
    id: Mapped[str] = _id()
    voyage_id: Mapped[str] = _ref("voyages.id", index=False)
    type: Mapped[str] = mapped_column(String(16))
    severity: Mapped[str] = mapped_column(String(16))
    magnitude: Mapped[float | None]             # how far past its baseline, in alert steps (monitoring.Finding)
    clear: Mapped[dict | None]                  # what a check must observe to close it (monitoring.Finding)
    title: Mapped[str]
    message: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(default=now)
    acknowledged_at: Mapped[datetime | None]
    resolved_at: Mapped[datetime | None]        # set when a later check no longer finds the condition
    __table_args__ = (
        Index("alerts_voyage", "voyage_id", "created_at"),
        # One unresolved alert per condition: an hourly check does not repeat what the operator already knows.
        Index("alerts_unresolved", "voyage_id", "type", unique=True, postgresql_where=text("resolved_at IS NULL"),
              sqlite_where=text("resolved_at IS NULL")))


class Database:
    def __init__(self, url: str):
        sqlite = url.startswith("sqlite")
        self.engine = create_engine(url, pool_pre_ping=not sqlite, hide_parameters=True,       # errors are logged
                                    **({} if sqlite else {"pool_size": 10}))
        if sqlite:
            @event.listens_for(self.engine, "connect")
            def _pragmas(conn, _):
                conn.execute("PRAGMA foreign_keys=ON")
                conn.execute("PRAGMA busy_timeout=5000")
        self._sessions = sessionmaker(self.engine, expire_on_commit=False)

    @contextmanager
    def tx(self):
        """One transaction: commit on success, roll back on any error."""
        with self._sessions() as s, s.begin():
            yield s


__all__ = ["Alert", "Base", "Database", "Plan", "Position", "RefreshToken", "Session", "Snapshot", "User", "Vessel",
           "Voyage"]
