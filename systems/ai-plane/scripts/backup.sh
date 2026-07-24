#!/usr/bin/env bash
set -euo pipefail
umask 077
export PGPASSWORD="$POSTGRES_PASSWORD"
while true; do
  touch /tmp/backup-loop-alive
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  target="/backups/lightrag-${stamp}.dump"
  pg_dump --format=custom --no-owner --no-acl \
    --host lightrag-postgres \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DATABASE" \
    --file "$target"
  sha256sum "$target" > "${target}.sha256"
  find /backups -type f -name 'lightrag-*.dump*' -mtime +14 -delete
  sleep 3600
done
