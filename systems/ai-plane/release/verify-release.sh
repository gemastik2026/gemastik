#!/usr/bin/env bash
set -euo pipefail

die() { printf '%s\n' "$*" >&2; exit 64; }
pass() { printf '  ✓ %s\n' "$*"; }

compose_project="${AI_PLANE_COMPOSE_PROJECT:-faishal-gemastik-ai-plane}"
adapter_port="${AI_PLANE_ADAPTER_PORT:-9621}"
firecrawl_port="${FIRECRAWL_HOST_PORT:-3002}"

release_dir="${1:-}"
env_file="${AI_PLANE_ENV_FILE:-}"
expected_release="${AI_PLANE_RELEASE_SHA:-}"

if [[ -z "$env_file" && -n "${AI_PLANE_HOME:-}" && -f "$AI_PLANE_HOME/config/ai-plane.env" ]]; then
  env_file="$AI_PLANE_HOME/config/ai-plane.env"
fi

if [[ -n "$env_file" && -f "$env_file" ]]; then
  set -a
  . "$env_file"
  set +a
  [[ -z "$expected_release" ]] || export AI_PLANE_RELEASE_SHA="$expected_release"
fi

if [[ -n "$release_dir" ]]; then
  compose_file="$release_dir/systems/ai-plane/compose.yml"
  [[ -f "$compose_file" ]] || die "compose file not found: $compose_file"
  compose() {
    if [[ -n "$env_file" && -f "$env_file" ]]; then
      docker compose --env-file "$env_file" -p "$compose_project" -f "$compose_file" "$@"
    else
      docker compose -p "$compose_project" -f "$compose_file" "$@"
    fi
  }
else
  compose() {
    if [[ -n "$env_file" && -f "$env_file" ]]; then
      docker compose --env-file "$env_file" -p "$compose_project" "$@"
    else
      docker compose -p "$compose_project" "$@"
    fi
  }
fi

firecrawl_services=(
  firecrawl-api
  firecrawl-playwright
  firecrawl-redis
  firecrawl-rabbitmq
  firecrawl-postgres
)

echo "--- Firecrawl release gate ---"
echo ""
echo "1) Firecrawl service boundary"

for svc in "${firecrawl_services[@]}"; do
  container="$(compose ps -q "$svc" 2>/dev/null || true)"
  [[ -n "$container" ]] || die "firecrawl service not running: $svc"
  pass "$svc container exists"

  status="$(docker inspect --format '{{ .State.Status }}' "$container")"
  [[ "$status" == "running" ]] || die "firecrawl $svc not running (status: $status)"
  pass "$svc is running"

  health="$(docker inspect --format '{{ .State.Health.Status }}' "$container" 2>/dev/null || echo "none")"
  [[ "$health" == "healthy" ]] || die "firecrawl $svc not healthy (health: $health)"
  pass "$svc is healthy"
done

echo ""
echo "2) API endpoint"
curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:${firecrawl_port}/" >/dev/null \
  || die "firecrawl API not responding at 127.0.0.1:${firecrawl_port}"
pass "API responds at 127.0.0.1:${firecrawl_port}"

echo ""
echo "3) API command"
api_container="$(compose ps -q firecrawl-api)"
api_cmd="$(docker inspect --format '{{ json .Config.Cmd }}' "$api_container")"
[[ "$api_cmd" == *"harness.js"* ]] || die "API command missing harness.js: $api_cmd"
[[ "$api_cmd" == *"--start-docker"* ]] || die "API command missing --start-docker: $api_cmd"
pass "API command contains harness.js --start-docker"

echo ""
echo "4) Image digest pinning"
for svc in "${firecrawl_services[@]}"; do
  container="$(compose ps -q "$svc")"
  image="$(docker inspect --format '{{ .Config.Image }}' "$container")"
  [[ "$image" == *"@sha256:"* ]] || die "firecrawl $svc image not pinned to digest: $image"
  pass "$svc pinned to digest"
done

echo ""
echo "5) Port binding"
published="$(compose port firecrawl-api 3002 2>/dev/null || true)"
[[ "$published" == "127.0.0.1:${firecrawl_port}" ]] || die "API published port mismatch: $published"
pass "API published as 127.0.0.1:${firecrawl_port}"

for svc in "${firecrawl_services[@]}"; do
  [[ "$svc" == "firecrawl-api" ]] && continue
  container="$(compose ps -q "$svc" 2>/dev/null || true)"
  [[ -z "$container" ]] && continue
  published_ports="$(docker inspect --format '{{ range $bindings := .NetworkSettings.Ports }}{{ range $bindings }}{{ .HostIp }}:{{ .HostPort }}{{ "\n" }}{{ end }}{{ end }}' "$container" 2>/dev/null || true)"
  if [[ -n "$published_ports" ]]; then
    die "firecrawl $svc has unexpected published ports: $published_ports"
  fi
done
pass "No other firecrawl ports published"

echo ""
echo "6) Postgres mount"
pg_container="$(compose ps -q firecrawl-postgres)"
[[ -n "${AI_PLANE_HOME:-}" ]] || die "AI_PLANE_HOME not set"
pg_source="$(docker inspect --format '{{ range .Mounts }}{{ if eq .Destination "/var/lib/postgresql/data" }}{{ .Source }}{{ end }}{{ end }}' "$pg_container")"
[[ "$pg_source" == "${AI_PLANE_HOME}/data/firecrawl-postgres" ]] \
  || die "Postgres mount mismatch: $pg_source (expected AI_PLANE_HOME/data/firecrawl-postgres)"
pass "Postgres mount under AI_PLANE_HOME"

echo ""
echo "7) Proxy and blocklist checks"
for svc in "${firecrawl_services[@]}"; do
  container="$(compose ps -q "$svc")"
  env_json="$(docker inspect --format '{{ json .Config.Env }}' "$container")"
  if echo "$env_json" | grep -qi "http_proxy\|https_proxy\|no_proxy\|DISABLE_BLOCKLIST"; then
    die "firecrawl $svc has proxy or blocklist env"
  fi
done
pass "No proxy or disabled-blocklist env keys"

echo ""
echo "8) AI-plane model and revision checks"
expected_commit="${AI_PLANE_RELEASE_SHA:-}"
if [[ -n "$expected_commit" ]]; then
  for service in lightrag-adapter lightrag-postgres mineru-api ai-inference; do
    container="$(compose ps -q "$service" 2>/dev/null || true)"
    [[ -n "$container" ]] || die "service not running: $service"
    revision="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$container")"
    [[ "$revision" == "$expected_commit" ]] \
      || die "image revision mismatch: $service (expected $expected_commit, got $revision)"
  done
  pass "AI-plane image revisions match commit"
fi

if [[ -n "$release_dir" ]]; then
  python3 "$release_dir/systems/ai-plane/release/verify-runtime-models.py" \
    --root "${AI_PLANE_HOME:-}" \
    --release-dir "$release_dir/systems/ai-plane" 2>/dev/null \
    || die "runtime model verification failed"
  pass "Runtime model verification passed"
fi

echo ""
echo "9) AI-plane Endpoint HTTP Health Probes"
curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:${adapter_port}/health" >/dev/null \
  || die "Endpoint probe failed for: http://127.0.0.1:${adapter_port}/health"
pass "Endpoint probe succeeded: http://127.0.0.1:${adapter_port}/health"

for probe in "mineru-api|http://127.0.0.1:8000/v1/health" "ai-inference|http://127.0.0.1:8001/health"; do
  service="${probe%%|*}"
  endpoint="${probe#*|}"
  container="$(compose ps -q "$service" 2>/dev/null || true)"
  [[ -n "$container" ]] || die "Endpoint probe container missing: $service"
  docker exec "$container" python3 -c \
    "import urllib.request; urllib.request.urlopen('$endpoint', timeout=10).read()" \
    >/dev/null \
    || die "Endpoint probe failed for: $service $endpoint"
  pass "Endpoint probe succeeded in $service: $endpoint"
done

echo ""
echo "10) MinerU GPU device and locked Torch model mount"
mineru_container="$(compose ps -q mineru-api 2>/dev/null || true)"
[[ -n "$mineru_container" ]] || die "mineru-api container missing"
mineru_gpu="$(docker inspect --format '{{ range .Config.Env }}{{ if eq . "MINERU_DEVICE_MODE=cuda" }}cuda{{ end }}{{ end }}' "$mineru_container" 2>/dev/null || true)"
[[ "$mineru_gpu" == "cuda" ]] || die "mineru-api container is missing MINERU_DEVICE_MODE=cuda"
device_requests="$(docker inspect --format '{{ json .HostConfig.DeviceRequests }}' "$mineru_container" 2>/dev/null || true)"
[[ "$device_requests" == *'"DeviceIDs":["1"]'* || "$device_requests" == *'"DeviceIDs": ["1"]'* ]] \
  || die "mineru-api container is not restricted to GPU 1: $device_requests"
lock_path="${release_dir:+$release_dir/systems/ai-plane/models.lock.json}"
if [[ -n "$lock_path" && -f "$lock_path" ]]; then
  expected_revision="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["mineru"]["opendatalab/MinerU-4_models_torch"])' "$lock_path")"
  mount_info="$(docker inspect --format '{{ range .Mounts }}{{ if eq .Destination "/models/mineru-pipeline/MinerU-4_models_torch" }}{{ .Source }}|{{ .RW }}{{ end }}{{ end }}' "$mineru_container" 2>/dev/null || true)"
  expected_mount="${AI_PLANE_HOME:-}/data/models/mineru-pipeline/snapshots/${expected_revision}|false"
  [[ "$mount_info" == "$expected_mount" ]] \
    || die "mineru-api Torch snapshot mount mismatch: $mount_info"
  pass "mineru-api mounts locked read-only Torch snapshot"
fi
docker exec "$mineru_container" python3 /opt/gemastik/mineru_gpu_check.py --verify >/dev/null \
  || die "mineru-api effective CUDA/Torch startup check failed"
pass "mineru-api effective CUDA Torch check passed"

echo ""
echo "verify-release: all checks passed"
