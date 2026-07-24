#!/usr/bin/env bash
set -euo pipefail
export PGPASSWORD="$POSTGRES_PASSWORD"
if [[ $# -ne 1 || ! -f "$1" ]]; then
  echo "usage: restore.sh /backups/lightrag-TIMESTAMP.dump" >&2
  exit 64
fi
sha256sum --check "$1.sha256"
pg_restore --clean --if-exists --no-owner --no-acl \
  --host lightrag-postgres \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DATABASE" \
  "$1"
