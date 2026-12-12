#!/bin/sh
set -eu

# Next's development output is disposable. Removing all of it at process start
# prevents a build that was compiled from an older source tree (for example
# after pulling a commit while the container kept running) from being reused.
# A stale webpack/Turbopack module here used to surface as a browser runtime
# error even though the checked-out source had already been fixed.
build_dir="${NEXT_DEV_DIR:-.next}"
if [ -d "$build_dir" ]; then
  # .next itself may be a Docker volume mount, so clear its contents rather
  # than trying to unlink the mount point.
  for entry in "$build_dir"/* "$build_dir"/.[!.]* "$build_dir"/..?*; do
    if [ -e "$entry" ] || [ -L "$entry" ]; then
      rm -rf -- "$entry"
    fi
  done
elif [ -e "$build_dir" ] || [ -L "$build_dir" ]; then
  rm -rf -- "$build_dir"
fi

exec next dev "$@"
