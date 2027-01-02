"""Brings the database to this release's schema; run before the server starts.

After a rollback the database can be ahead of the image. Migrations must therefore stay compatible with the previous
release (add first, remove a release later), and an older image starts on a newer schema instead of refusing."""
import logging
import sys

from alembic import command
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine

from .config import settings


def main(url: str = settings.database_url) -> None:
    cfg = Config("alembic.ini")
    cfg.attributes["url"] = url
    with create_engine(url).connect() as c:
        current = MigrationContext.configure(c).get_current_revision()
    known = {r.revision for r in ScriptDirectory.from_config(cfg).walk_revisions()}
    if current is not None and current not in known:
        logging.warning("The database is at revision %s, newer than this release. Starting without migrating.", current)
        return
    command.upgrade(cfg, "head")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, stream=sys.stderr)
    main()
