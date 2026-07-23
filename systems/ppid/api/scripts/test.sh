#!/usr/bin/env bash
set -euo pipefail

api_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
python3 -m venv "$api_root/.venv"
"$api_root/.venv/bin/pip" install --disable-pip-version-check -r "$api_root/requirements-dev.txt"
cd "$api_root"
exec .venv/bin/python -m pytest "$@"
