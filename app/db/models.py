"""Persistence models for Phase 1: exclusion zones, their audit trail, and persisted route sets."""
import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Index, String, Text
from sqlalchemy.types import TypeDecorator
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class UTCDateTime(TypeDecorator):
    """Timezone-aware UTC datetimes on every backend. SQLite has no offset storage, so values are stored as
    naive UTC and re-tagged as UTC on load (QA-006). Naive inputs are interpreted as UTC."""
    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        value = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
        return value.replace(tzinfo=None) if dialect.name == "sqlite" else value

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _uuid() -> str:
    return uuid.uuid4().hex


def _now() -> datetime:
    return datetime.now(timezone.utc)


class ExclusionZoneRow(Base):
    __tablename__ = "exclusion_zones"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(20))                   # polygon | circle
    source_type: Mapped[str] = mapped_column(String(30), default="user")
    reason: Mapped[str] = mapped_column(Text, default="")
    spec: Mapped[dict] = mapped_column(JSON)                         # the user's definition (vertices / centre+radius)
    geometry: Mapped[dict] = mapped_column(JSON)                     # effective (buffered) GeoJSON, EPSG:4326
    buffer_km: Mapped[float] = mapped_column(Float, default=0.0)
    valid_from: Mapped[Optional[datetime]] = mapped_column(UTCDateTime(), nullable=True)
    valid_to: Mapped[Optional[datetime]] = mapped_column(UTCDateTime(), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[str] = mapped_column(String(120), default="anonymous")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now, onupdate=_now)
    deleted_at: Mapped[Optional[datetime]] = mapped_column(UTCDateTime(), nullable=True)


class ConstraintEventRow(Base):
    __tablename__ = "constraint_events"
    __table_args__ = (Index("ix_constraint_events_zone", "zone_id"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    zone_id: Mapped[str] = mapped_column(String(32), ForeignKey("exclusion_zones.id"))
    event_type: Mapped[str] = mapped_column(String(30))              # created | updated | deleted
    actor: Mapped[str] = mapped_column(String(120), default="anonymous")
    request_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    before: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    after: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now)


class RouteSetRow(Base):
    __tablename__ = "route_sets"
    __table_args__ = (Index("ix_route_sets_created_at", "created_at"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    kind: Mapped[str] = mapped_column(String(20), default="candidates")   # candidates | reroute
    status: Mapped[str] = mapped_column(String(30))
    request: Mapped[dict] = mapped_column(JSON)
    request_hash: Mapped[str] = mapped_column(String(32))
    constraint_fingerprint: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    applied_zone_ids: Mapped[list] = mapped_column(JSON, default=list)
    versions: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON)                        # full response body
    request_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now)


class VesselRow(Base):
    __tablename__ = "vessels"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200))
    vessel_type: Mapped[str] = mapped_column(String(50))
    imo_number: Mapped[Optional[str]] = mapped_column(String(7), nullable=True)
    dwt_t: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    length_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    beam_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    design_draft_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    service_speed_kn: Mapped[float] = mapped_column(Float)
    ref_speed_kn: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    ref_consumption_tpd: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    fuel_type: Mapped[str] = mapped_column(String(20), default="VLSFO")
    data_source: Mapped[str] = mapped_column(String(200), default="user-entered")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now, onupdate=_now)


class VoyageRow(Base):
    __tablename__ = "voyages"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(200))
    vessel_id: Mapped[Optional[str]] = mapped_column(String(32), ForeignKey("vessels.id"), nullable=True)
    status: Mapped[str] = mapped_column(String(30), default="draft")   # draft|pending_review|approved|rejected
    current_version: Mapped[int] = mapped_column(default=0)
    departure_time: Mapped[Optional[datetime]] = mapped_column(UTCDateTime(), nullable=True)
    created_by: Mapped[str] = mapped_column(String(120), default="anonymous")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now, onupdate=_now)


class RouteVersionRow(Base):
    """Immutable snapshot of the route geometry and its validation context."""
    __tablename__ = "route_versions"
    __table_args__ = (Index("ix_route_versions_voyage", "voyage_id", "version", unique=True),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    voyage_id: Mapped[str] = mapped_column(String(32), ForeignKey("voyages.id"))
    version: Mapped[int] = mapped_column()
    source_route_set_id: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    source_candidate_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    label: Mapped[str] = mapped_column(String(200))
    coordinates: Mapped[list] = mapped_column(JSON)
    distance_km: Mapped[float] = mapped_column(Float)
    validation: Mapped[dict] = mapped_column(JSON)
    constraint_fingerprint: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    engine_versions: Mapped[dict] = mapped_column(JSON)
    reason: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(120), default="anonymous")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now)


class VoyageEventRow(Base):
    __tablename__ = "voyage_events"
    __table_args__ = (Index("ix_voyage_events_voyage", "voyage_id"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    voyage_id: Mapped[str] = mapped_column(String(32), ForeignKey("voyages.id"))
    event_type: Mapped[str] = mapped_column(String(30))   # created|version_added|submitted|approved|rejected
    version: Mapped[Optional[int]] = mapped_column(nullable=True)
    actor: Mapped[str] = mapped_column(String(120), default="anonymous")
    comment: Mapped[str] = mapped_column(Text, default="")
    details: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    request_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime(), default=_now)
