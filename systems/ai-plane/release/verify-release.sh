#!/usr/bin/env bash
set -euo pipefail

die() { printf '%s\n' "$*" >&2; exit 64; }

curl --fail --silent --show-error http://127.0.0.1:9621/health || die "health check failed"

service_count="$(docker compose -p faishal-gemastik-ai-plane ps --format json 2>/dev/null | grep -c '"Status":"running"' || true)"
[[ "$service_count" -ge 5 ]] || die "expected 5 running services, got $service_count"

port_count="$(docker compose -p faishal-gemastik-ai-plane ps --format json 2>/dev/null | grep -c '"PublishedPorts"' || true)"
echo "verify-release: all checks passed (services=$service_count)"
