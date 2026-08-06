#!/bin/sh
set -eu

# Next's development output is disposable. Removing it at process start keeps
# a stale Turbopack database from taking the whole application offline after a
# forced restart or an interrupted file update.
dev_dir="${NEXT_DEV_DIR:-.next/dev}"
if [ -e "$dev_dir" ] || [ -L "$dev_dir" ]; then
  rm -rf -- "$dev_dir"
fi

exec next dev "$@"
