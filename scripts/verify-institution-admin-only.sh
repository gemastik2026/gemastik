#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

fail() {
  printf 'verification failed: %s\n' "$1" >&2
  exit 1
}

check_absent() {
  local pattern="$1"
  shift
  if rg -n --glob '!**/node_modules/**' --glob '!**/.venv/**' "$pattern" "$@"; then
    fail "unexpected runtime match for ${pattern}"
  fi
}

check_present() {
  local pattern="$1"
  shift
  rg -n --glob '!**/node_modules/**' --glob '!**/.venv/**' "$pattern" "$@" >/dev/null || fail "missing required match for ${pattern}"
}

api_paths=(systems/dukcapil/api/app systems/dpmptsp/api/app)
web_sources=(systems/dukcapil/web/src systems/dpmptsp/web/src)
deployment_files=(compose.dev.yml systems/dukcapil/.env.example systems/dpmptsp/.env.example systems/dukcapil/compose.yml systems/dukcapil/compose.dev.yml systems/dpmptsp/compose.yml systems/dpmptsp/compose.dev.yml)

check_absent '/api/public|/api/services|/api/officer|X-Officer-Token|OFFICER_TOKEN' "${api_paths[@]}" "${web_sources[@]}" "${deployment_files[@]}"
check_absent "allow_origins\\s*=\\s*\\[\\s*[\\\"']\\*[\\\"']\\s*\\]" "${api_paths[@]}"
check_absent 'Integration-Token|MCP_ACCESS_TOKEN|MCP_API_KEY' "${web_sources[@]}"
check_absent 'window\.prompt|localStorage\.(getItem|setItem).*token|sessionStorage\.(getItem|setItem).*token' "${web_sources[@]}"

check_present '/integration/v1/services' systems/dukcapil/api/app systems/dpmptsp/api/app systems/dukcapil/mcp-server/src systems/dpmptsp/mcp-server/src
check_present "credentials:\\s*[\\\"']include[\\\"']" "${web_sources[@]}"
check_present 'DUKCAPIL_ADMIN_USERNAME|DUKCAPIL_SESSION_SECRET|DUKCAPIL_ADMIN_ORIGINS' systems/dukcapil/.env.example systems/dukcapil/compose.yml systems/dukcapil/compose.dev.yml
check_present 'DPMPTSP_ADMIN_USERNAME|DPMPTSP_SESSION_SECRET|DPMPTSP_ADMIN_ORIGINS' systems/dpmptsp/.env.example systems/dpmptsp/compose.yml systems/dpmptsp/compose.dev.yml

printf 'institution admin-only verification: PASS\n'
