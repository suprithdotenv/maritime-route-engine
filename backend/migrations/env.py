from alembic import context
from sqlalchemy import create_engine

from platform_api.config import settings
from platform_api.db import Base, Utc


def render_item(kind, obj, _autogen):
    return "sa.DateTime(timezone=True)" if kind == "type" and isinstance(obj, Utc) else False


with create_engine(context.config.attributes.get("url") or settings.database_url).connect() as connection:
    context.configure(connection=connection, target_metadata=Base.metadata, render_item=render_item)
    with context.begin_transaction():
        context.run_migrations()
