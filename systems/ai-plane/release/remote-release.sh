#!/usr/bin/env bash
set -euo pipefail

root="${AI_PLANE_TEST_ROOT:-$HOME/gemastik-ai-plane}"
releases="$root/releases"
config="$root/config"
data="$root/data"
backups="$root/backups"
logs="$root/logs"
state="$root/state"
current="$root/current"

die() { printf '%s\n' "$*" >&2; exit 64; }

[[ "$root" != "/" && "$root" != "$HOME" && "$(basename "$root")" == "gemastik-ai-plane" ]] || die "invalid root: $root"

compose() {
  AI_PLANE_ENV_FILE="$config/ai-plane.env" docker compose \
    --env-file "$config/ai-plane.env" \
    -f "$current/systems/ai-plane/compose.yml" \
    "$@"
}

case "${1:-help}" in
  deploy)
    archive="${2:-}"
    [[ -n "$archive" && -f "$archive" ]] || die "usage: deploy /path/to/release.tar"

    mkdir -p "$releases" "$config" "$data/index-slots" \
      "$data/models/mineru-pipeline" "$data/models/mineru-vlm" "$data/models/bge-reranker-v2-m3" \
      "$backups" "$logs" "$state" "$root/bin" "$root/cloudflare-access" "$root/tools"

    exec 200>"$state/release.lock"
    flock -n 200 || die "another release operation is running"

    tmpdir="$(mktemp -d "$releases/.extract.XXXXXX")"
    trap 'rm -rf "$tmpdir"' EXIT
    tar -xf "$archive" -C "$tmpdir" --no-same-owner --no-same-permissions

    commit="$(cat "$tmpdir/RELEASE_COMMIT")"
    [[ "$commit" =~ ^[a-f0-9]{40}$ ]] || die "invalid RELEASE_COMMIT"
    target="$releases/$commit"
    [[ ! -d "$target" ]] || die "release $commit already exists"

    ( cd "$tmpdir" && sha256sum --check RELEASE_MANIFEST.sha256 ) || die "release manifest checksum failed"

    mv "$tmpdir" "$target"
    trap '' EXIT

    echo "deploy: extracted release $commit"

    next_link="$root/.current.$commit"
    ln -s "releases/$commit" "$next_link"
    mv -Tf "$next_link" "$current"
    echo "deploy: switched current to $commit"
    ;;

  preflight)
    cd "$current/systems/ai-plane" 2>/dev/null || die "no current release"
    python3 release/preflight.py \
      --ai-plane-home "$root" \
      --slot "${AI_PLANE_INDEX_SLOT:-default}" \
      --compose-file compose.yml
    ;;

  start-candidate)
    slot="${2:-}"
    [[ "$slot" =~ ^[a-f0-9]{40}$ ]] || die "usage: start-candidate SLOT (40 hex chars)"
    export AI_PLANE_INDEX_SLOT="$slot"
    mkdir -p "$data/index-slots/$slot/postgres" "$data/index-slots/$slot/lightrag"
    state_file="$state/candidate.$slot.json"
    cat > "$state_file" <<EOF
{
  "slot": "$slot",
  "started_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "status": "starting",
  "campaign": null
}
EOF
    compose up -d lightrag-postgres lightrag-adapter mineru-api ai-inference
    cat > "$state_file" <<EOF
{
  "slot": "$slot",
  "started_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "status": "running",
  "campaign": null
}
EOF
    echo "start-candidate: candidate slot $slot running"
    ;;

  record-campaign)
    campaign="${2:-}"
    [[ "$campaign" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]] || die "usage: record-campaign UUID"
    state_file="$(ls "$state"/candidate.*.json 2>/dev/null | head -1)"
    [[ -n "$state_file" ]] || die "no candidate state file found"
    slot="$(basename "$state_file" .json | sed 's/candidate.//')"
    cat > "$state_file" <<EOF
{
  "slot": "$slot",
  "started_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "status": "running",
  "campaign": "$campaign"
}
EOF
    echo "record-campaign: bound campaign $campaign to slot $slot"
    ;;

  activate)
    state_file="$(ls "$state"/candidate.*.json 2>/dev/null | head -1)"
    [[ -n "$state_file" ]] || die "no candidate state file found"
    slot="$(basename "$state_file" .json | sed 's/candidate.//')"
    cat > "$state_file" <<EOF
{
  "slot": "$slot",
  "activated_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "status": "active"
}
EOF
    echo "activate: candidate slot $slot marked active"
    ;;

  rollback)
    state_file="$(ls "$state"/candidate.*.json 2>/dev/null | head -1)"
    [[ -n "$state_file" ]] || die "no candidate state file found"
    slot="$(basename "$state_file" .json | sed 's/candidate.//')"
    old_slot="${AI_PLANE_PREVIOUS_INDEX_SLOT:-default}"
    export AI_PLANE_INDEX_SLOT="$old_slot"
    compose up -d lightrag-postgres lightrag-adapter mineru-api ai-inference
    compose stop lightrag-postgres lightrag-adapter 2>/dev/null || true
    echo "rollback: restored slot $old_slot, candidate $slot stopped"
    rm -f "$state_file"
    ;;
  status)
    cd "$root" 2>/dev/null || die "no release directory"
    if [[ -L "$current" ]]; then
      echo "current release: $(basename "$(readlink -f "$current")")"
    fi
    if command -v docker &>/dev/null && compose ps --format json 2>/dev/null; then
      :
    else
      echo "AI plane not running"
    fi
    ;;

  logs)
    service="${2:-}"
    if [[ -n "$service" ]]; then
      compose logs --tail=100 "$service" 2>/dev/null || echo "service not found: $service"
    else
      compose logs --tail=50 2>/dev/null || echo "AI plane not running"
    fi
    ;;

  verify)
    if command -v docker &>/dev/null && compose ps --format json &>/dev/null; then
      curl --fail --silent --show-error http://127.0.0.1:9621/health || die "health check failed"
      expected_commit="$(cat "$current/RELEASE_COMMIT")"
      for service in lightrag-adapter lightrag-postgres mineru-api ai-inference; do
        container="$(compose ps -q "$service")"
        [[ -n "$container" ]] || die "service not running: $service"
        revision="$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$container")"
        [[ "$revision" == "$expected_commit" ]] || die "image revision mismatch: $service"
      done
      python3 "$current/systems/ai-plane/release/verify-runtime-models.py" \
        --root "$root" || die "runtime model verification failed"
      echo "verify: AI plane is running and healthy"
    else
      die "AI plane is not running"
    fi
    ;;

  stop)
    cd "$root" 2>/dev/null || true
    compose down 2>/dev/null || true
    echo "AI plane stopped"
    ;;

  cleanup-inventory)
    cd "$current/systems/ai-plane" 2>/dev/null || die "no current release"
    mkdir -p "$state"
    python3 release/cleanup.py inventory \
      --root "$root" \
      --active-sha "$(cat "$current/RELEASE_COMMIT")" \
      > "$state/cleanup-inventory.json"
    echo "cleanup-inventory: written to $state/cleanup-inventory.json"
    ;;

  cleanup-apply)
    digest="${2:-}"
    [[ -n "$digest" ]] || die "usage: cleanup-apply SHA256"
    cd "$current/systems/ai-plane" 2>/dev/null || die "no current release"
    python3 release/cleanup.py apply \
      --inventory "$state/cleanup-inventory.json" \
      --confirm-sha256 "$digest"
    echo "cleanup-apply: inventory applied"
    ;;

  help|--help|-h)
    cat <<EOF
usage: remote-release.sh <command> [args]

Commands:
  deploy <archive>       Extract and verify release archive
  preflight              Run preflight checks (read-only)
  start-candidate SLOT   Start candidate services with new index slot
  record-campaign UUID   Bind campaign UUID to running candidate
  activate               Mark candidate as active
  rollback               Restore previous index slot and stop candidate
  status                 Show Compose status
  logs [service]         Show logs
  verify                 Run verification
  stop                   Stop services
  cleanup-inventory      Inventory removable artifacts
  cleanup-apply SHA256   Remove inventoried artifacts
EOF
    ;;

  *)
    die "unknown command: $1"
    ;;
esac
