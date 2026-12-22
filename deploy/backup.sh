#!/bin/sh
# Online backup of the VoyageIQ database (shared zones, vessels, voyages) to a file on the host.
#   deploy/backup.sh [output-file]        default: ./voyageiq-YYYY-MM-DD.db
# Set COMPOSE to the compose command of your deployment, e.g.
#   COMPOSE="docker compose -f docker-compose.yml -f docker-compose.prod.yml" deploy/backup.sh /var/backups/x.db
# Uses SQLite's backup API, which is safe while the API keeps running. Nothing is left inside the container.
set -eu
COMPOSE=${COMPOSE:-docker compose}
OUT=${1:-voyageiq-$(date +%F).db}
TMP="$OUT.partial"
$COMPOSE exec -T backend sh -c '
  python -c "import sqlite3; s=sqlite3.connect(\"/state/voyageiq.db\"); d=sqlite3.connect(\"/tmp/voyageiq-backup.db\"); s.backup(d); d.close(); s.close()" \
  && cat /tmp/voyageiq-backup.db; rc=$?; rm -f /tmp/voyageiq-backup.db; exit $rc' > "$TMP"
python3 -c "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); r=c.execute('pragma integrity_check').fetchone()[0]; sys.exit(0 if r=='ok' else 1)" "$TMP" \
  || { echo "backup failed integrity check" >&2; rm -f "$TMP"; exit 1; }
mv "$TMP" "$OUT"
echo "Backup written to $OUT ($(wc -c < "$OUT") bytes, integrity ok)"
