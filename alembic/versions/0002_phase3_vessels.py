"""Phase 3: vessel profiles

Revision ID: 0002_phase3
Revises: 0001_phase1
Create Date: 2026-12-11
"""
from alembic import op
import sqlalchemy as sa

revision = "0002_phase3"
down_revision = "0001_phase1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "vessels",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("vessel_type", sa.String(50), nullable=False),
        sa.Column("imo_number", sa.String(7), nullable=True),
        sa.Column("dwt_t", sa.Float(), nullable=True),
        sa.Column("length_m", sa.Float(), nullable=True),
        sa.Column("beam_m", sa.Float(), nullable=True),
        sa.Column("design_draft_m", sa.Float(), nullable=True),
        sa.Column("service_speed_kn", sa.Float(), nullable=False),
        sa.Column("ref_speed_kn", sa.Float(), nullable=True),
        sa.Column("ref_consumption_tpd", sa.Float(), nullable=True),
        sa.Column("fuel_type", sa.String(20), nullable=False),
        sa.Column("data_source", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("vessels")
