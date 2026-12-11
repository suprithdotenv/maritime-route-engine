"""Exclusion-zone persistence, audit events and conversion to routing constraints."""
from datetime import datetime, timezone
from typing import Iterable, List, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session
from shapely.geometry import mapping

from app.api.errors import ApiError
from app.db.models import ConstraintEventRow, ExclusionZoneRow
from app.routing.constraints import (
    ConstraintError, ConstraintSet, ExclusionZone, build_zone_geometry, geometry_from_geojson,
)


def _utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def build_geometry(defn) -> dict:
    """Validate a zone definition (ZoneDefinition-like) and return (spec, effective GeoJSON)."""
    try:
        geom = build_zone_geometry(defn.kind, coordinates=defn.coordinates, center=defn.center,
                                   radius_km=defn.radius_km, buffer_distance_km=defn.buffer_km)
    except ConstraintError as e:
        raise ApiError(422, e.code, str(e), e.details)
    spec = {"kind": defn.kind, "coordinates": defn.coordinates, "center": defn.center,
            "radius_km": defn.radius_km, "buffer_km": defn.buffer_km}
    return spec, mapping(geom)


def row_to_zone(row: ExclusionZoneRow) -> ExclusionZone:
    return ExclusionZone(
        id=row.id, name=row.name, geometry=geometry_from_geojson(row.geometry), kind=row.kind,
        source_type=row.source_type, reason=row.reason, buffer_km=row.buffer_km,
        valid_from=_utc(row.valid_from), valid_to=_utc(row.valid_to), active=row.active, spec=row.spec,
    )


def zone_snapshot(row: ExclusionZoneRow) -> dict:
    return {
        "name": row.name, "kind": row.kind, "source_type": row.source_type, "reason": row.reason,
        "spec": row.spec, "buffer_km": row.buffer_km, "active": row.active,
        "valid_from": row.valid_from.isoformat() if row.valid_from else None,
        "valid_to": row.valid_to.isoformat() if row.valid_to else None,
    }


def zone_out(row: ExclusionZoneRow, now: Optional[datetime] = None) -> dict:
    now = now or datetime.now(timezone.utc)
    z = row_to_zone(row)
    return {
        "id": row.id, "name": row.name, "kind": row.kind, "source_type": row.source_type, "reason": row.reason,
        "spec": row.spec, "geometry": row.geometry, "buffer_km": row.buffer_km,
        "valid_from": _utc(row.valid_from), "valid_to": _utc(row.valid_to), "active": row.active,
        "effective_now": z.is_effective(now), "created_by": row.created_by,
        "created_at": _utc(row.created_at), "updated_at": _utc(row.updated_at),
    }


class ZoneService:
    def __init__(self, session: Session):
        self.s = session

    def _event(self, row, event_type, actor, request_id, before, after):
        self.s.add(ConstraintEventRow(zone_id=row.id, event_type=event_type, actor=actor, request_id=request_id,
                                      before=before, after=after))

    def list(self, include_inactive: bool = True) -> List[ExclusionZoneRow]:
        q = select(ExclusionZoneRow).where(ExclusionZoneRow.deleted_at.is_(None)).order_by(ExclusionZoneRow.created_at)
        rows = list(self.s.scalars(q))
        return rows if include_inactive else [r for r in rows if r.active]

    def get(self, zone_id: str) -> ExclusionZoneRow:
        row = self.s.get(ExclusionZoneRow, zone_id)
        if row is None or row.deleted_at is not None:
            raise ApiError(404, "NOT_FOUND", f"Exclusion zone '{zone_id}' not found.")
        return row

    def create(self, body, actor: str, request_id: Optional[str]) -> ExclusionZoneRow:
        spec, geom = build_geometry(body)
        row = ExclusionZoneRow(name=body.name, kind=body.kind, source_type=body.source_type, reason=body.reason,
                               spec=spec, geometry=geom, buffer_km=body.buffer_km,
                               valid_from=_utc(body.valid_from), valid_to=_utc(body.valid_to),
                               active=body.active, created_by=actor)
        self.s.add(row)
        self.s.flush()
        self._event(row, "created", actor, request_id, None, zone_snapshot(row))
        self.s.commit()
        return row

    def update(self, zone_id: str, body, actor: str, request_id: Optional[str]) -> ExclusionZoneRow:
        row = self.get(zone_id)
        before = zone_snapshot(row)
        data = body.model_dump(exclude_unset=True)
        if "geometry" in data and body.geometry is not None:
            spec, geom = build_geometry(body.geometry)
            row.kind, row.spec, row.geometry, row.buffer_km = body.geometry.kind, spec, geom, body.geometry.buffer_km
        for f in ("name", "reason", "active"):
            if f in data and data[f] is not None:
                setattr(row, f, data[f])
        for f in ("valid_from", "valid_to"):
            if f in data:
                setattr(row, f, _utc(data[f]))
        if row.valid_from and row.valid_to and _utc(row.valid_to) <= _utc(row.valid_from):
            raise ApiError(422, "VALIDATION_ERROR", "valid_to must be after valid_from.")
        row.updated_at = datetime.now(timezone.utc)
        self._event(row, "updated", actor, request_id, before, zone_snapshot(row))
        self.s.commit()
        return row

    def delete(self, zone_id: str, actor: str, request_id: Optional[str]) -> None:
        row = self.get(zone_id)
        before = zone_snapshot(row)
        row.deleted_at = datetime.now(timezone.utc)
        row.active = False
        self._event(row, "deleted", actor, request_id, before, None)
        self.s.commit()

    def events(self, zone_id: str) -> List[ConstraintEventRow]:
        if self.s.get(ExclusionZoneRow, zone_id) is None:   # audit history stays readable after deletion
            raise ApiError(404, "NOT_FOUND", f"Exclusion zone '{zone_id}' not found.")
        q = select(ConstraintEventRow).where(ConstraintEventRow.zone_id == zone_id).order_by(ConstraintEventRow.at)
        return list(self.s.scalars(q))

    def constraint_set(self, selection, window=None) -> ConstraintSet:
        """Build the effective ConstraintSet for a request's ConstraintSelection."""
        at = _utc(selection.evaluate_at) or datetime.now(timezone.utc)
        zones: List[ExclusionZone] = []
        if selection.use_saved_zones:
            rows = self.list(include_inactive=True)
            if selection.zone_ids is not None:
                wanted = set(selection.zone_ids)
                missing = wanted - {r.id for r in rows}
                if missing:
                    raise ApiError(404, "NOT_FOUND", "Unknown exclusion zone id(s).", {"zone_ids": sorted(missing)})
                rows = [r for r in rows if r.id in wanted]
            zones.extend(row_to_zone(r) for r in rows)
        for i, iz in enumerate(selection.inline_zones):
            spec, geom = build_geometry(iz)
            zones.append(ExclusionZone(id=f"inline-{i + 1}", name=iz.name, geometry=geometry_from_geojson(geom),
                                       kind=iz.kind, source_type="user", buffer_km=iz.buffer_km,
                                       valid_from=_utc(iz.valid_from), valid_to=_utc(iz.valid_to), spec=spec))
        return ConstraintSet(zones, at_time=at, window=window)
