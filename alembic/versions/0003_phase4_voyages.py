"""Phase 4: voyages, immutable route versions, approval events

Revision ID: 0003_phase4
Revises: 0002_phase3
Create Date: 2026-12-11
"""
from alembic import op
import sqlalchemy as sa

revision = "0003_phase4"
down_revision = "0002_phase3"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "voyages",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("vessel_id", sa.String(32), sa.ForeignKey("vessels.id"), nullable=True),
        sa.Column("status", sa.String(30), nullable=False),
        sa.Column("current_version", sa.Integer(), nullable=False),
        sa.Column("departure_time", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.String(120), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "route_versions",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("voyage_id", sa.String(32), sa.ForeignKey("voyages.id"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("source_route_set_id", sa.String(32), nullable=True),
        sa.Column("source_candidate_id", sa.String(64), nullable=True),
        sa.Column("label", sa.String(200), nullable=False),
        sa.Column("coordinates", sa.JSON(), nullable=False),
        sa.Column("distance_km", sa.Float(), nullable=False),
        sa.Column("validation", sa.JSON(), nullable=False),
        sa.Column("constraint_fingerprint", sa.String(32), nullable=True),
        sa.Column("engine_versions", sa.JSON(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("created_by", sa.String(120), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_route_versions_voyage", "route_versions", ["voyage_id", "version"], unique=True)
    op.create_table(
        "voyage_events",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("voyage_id", sa.String(32), sa.ForeignKey("voyages.id"), nullable=False),
        sa.Column("event_type", sa.String(30), nullable=False),
        sa.Column("version", sa.Integer(), nullable=True),
        sa.Column("actor", sa.String(120), nullable=False),
        sa.Column("comment", sa.Text(), nullable=False),
        sa.Column("details", sa.JSON(), nullable=True),
        sa.Column("request_id", sa.String(64), nullable=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_voyage_events_voyage", "voyage_events", ["voyage_id"])


def downgrade():
    op.drop_index("ix_voyage_events_voyage", table_name="voyage_events")
    op.drop_table("voyage_events")
    op.drop_index("ix_route_versions_voyage", table_name="route_versions")
    op.drop_table("route_versions")
    op.drop_table("voyages")
