"""Periodic housekeeping: bounded storage for anonymously created records."""
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select

from app.db.models import RouteSetRow, RouteVersionRow

logger = logging.getLogger(__name__)


def prune_route_sets(session, retention_hours: float, now=None) -> int:
    """Delete route sets older than the retention window that no voyage route version references.

    Every POST /routes/candidates or /routes/reroute with persist=true stores its full result so it can be
    evaluated, rerouted or saved as a voyage later. Without a retention window, public traffic would grow the
    database without bound. Voyages copy the geometry they keep, so pruning never loses voyage data.
    """
    if retention_hours <= 0:
        return 0
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(hours=retention_hours)
    referenced = select(RouteVersionRow.source_route_set_id).where(RouteVersionRow.source_route_set_id.is_not(None))
    res = session.execute(delete(RouteSetRow).where(RouteSetRow.created_at < cutoff)
                          .where(RouteSetRow.id.not_in(referenced)))
    session.commit()
    n = res.rowcount or 0
    if n:
        logger.info("Pruned %d route sets older than %.0f h", n, retention_hours)
    return n
