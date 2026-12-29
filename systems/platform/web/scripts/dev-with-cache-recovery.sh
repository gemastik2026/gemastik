#!/bin/sh
set -eu

build_dir="${NEXT_DEV_DIR:-.next}"
if [ -d "$build_dir" ]; then
  for entry in "$build_dir"/* "$build_dir"/.[!.]* "$build_dir"/..?*; do
    if [ -e "$entry" ] || [ -L "$entry" ]; then
      rm -rf -- "$entry"
    fi
  done
elif [ -e "$build_dir" ] || [ -L "$build_dir" ]; then
  rm -rf -- "$build_dir"
fi

exec next dev "$@"
