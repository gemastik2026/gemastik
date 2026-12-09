#!/usr/bin/env bash
set -euo pipefail

api_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
if [[ ! -x "$api_root/.venv/bin/pytest" ]]; then
  echo "Run npm run test:ppid-setup first." >&2
  exit 1
fi
cd "$api_root"
exec .venv/bin/python -m pytest "$@"
