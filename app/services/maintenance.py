"""Periodic housekeeping: bounded storage for anonymously created records."""
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, select

from app.db.models import RouteSetRow, RouteVersionRow

logger = logging.getLogger(__name__)


def prune_route_sets(session, retention_hours: float, now=None, max_rows: int = 0) -> int:
    """Delete route sets older than the retention window that no voyage route version references.

    Every POST /routes/candidates or /routes/reroute with persist=true stores its full result so it can be
    evaluated, rerouted or saved as a voyage later. Without a retention window, public traffic would grow the
    database without bound. Voyages copy the geometry they keep, so pruning never loses voyage data.
    """
    referenced = select(RouteVersionRow.source_route_set_id).where(RouteVersionRow.source_route_set_id.is_not(None))
    n = 0
    if retention_hours > 0:
        cutoff = (now or datetime.now(timezone.utc)) - timedelta(hours=retention_hours)
        res = session.execute(delete(RouteSetRow).where(RouteSetRow.created_at < cutoff)
                              .where(RouteSetRow.id.not_in(referenced)))
        n += res.rowcount or 0
    if max_rows > 0:
        # Hard cap regardless of age (PRI-011): a burst of anonymous traffic cannot fill the disk between
        # sweeps' retention windows. Oldest unreferenced sets go first.
        total = session.execute(select(func.count()).select_from(RouteSetRow)).scalar_one()
        excess = total - max_rows
        if excess > 0:
            oldest = (select(RouteSetRow.id).where(RouteSetRow.id.not_in(referenced))
                      .order_by(RouteSetRow.created_at).limit(excess))
            res = session.execute(delete(RouteSetRow).where(RouteSetRow.id.in_(oldest)))
            n += res.rowcount or 0
    session.commit()
    if n:
        logger.info("Pruned %d route sets (retention %.0f h, cap %d rows)", n, retention_hours, max_rows)
    return n
