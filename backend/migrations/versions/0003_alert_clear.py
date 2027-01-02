"""alert clear condition"""
import sqlalchemy as sa
from alembic import op

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('alerts', sa.Column('clear', sa.JSON(), nullable=True))
    # Alerts without a clear condition cannot close by themselves. The next check raises what still applies.
    op.execute("UPDATE alerts SET resolved_at = CURRENT_TIMESTAMP WHERE resolved_at IS NULL")


def downgrade():
    op.drop_column('alerts', 'clear')
