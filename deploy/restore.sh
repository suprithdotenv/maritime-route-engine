#!/bin/sh
# Restore the VoyageIQ database from a backup made by deploy/backup.sh. Stops the API for a few seconds.
#   COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml" deploy/restore.sh backup.db
set -eu
COMPOSE=${COMPOSE:-docker compose}
IN=${1:?usage: restore.sh <backup-file>}
python3 -c "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); r=c.execute('pragma integrity_check').fetchone()[0]; sys.exit(0 if r=='ok' else 1)" "$IN" \
  || { echo "$IN is not a valid SQLite database" >&2; exit 1; }
$COMPOSE stop backend
# Streamed through stdin (no bind mounts, works with SELinux); run as root only to fix ownership for the
# API's non-root user (uid 10001) and to drop the old WAL/SHM files, which belong to the replaced database.
$COMPOSE run --rm -T --no-deps -u root --entrypoint sh backend -c '
  cat > /state/voyageiq.db.restore && rm -f /state/voyageiq.db-wal /state/voyageiq.db-shm \
  && mv /state/voyageiq.db.restore /state/voyageiq.db \
  && chown 10001:10001 /state/voyageiq.db && chmod 600 /state/voyageiq.db' < "$IN"
$COMPOSE start backend
echo "Restored $IN; the API is starting (check /api/v1/health)."
