"""Index route_sets.created_at for the retention sweep

Revision ID: 0004_retention
Revises: 0003_phase4
Create Date: 2026-12-22
"""
from alembic import op

revision = "0004_retention"
down_revision = "0003_phase4"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index("ix_route_sets_created_at", "route_sets", ["created_at"])


def downgrade():
    op.drop_index("ix_route_sets_created_at", table_name="route_sets")
