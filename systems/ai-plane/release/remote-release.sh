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

    mkdir -p "$releases" "$config" "$data/postgres" "$data/lightrag" \
      "$data/mineru/models" "$data/reranker/models/bge-reranker-v2-m3" \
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
      for service in lightrag-adapter skill-evaluator lightrag-postgres mineru office-converter; do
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

  help|--help|-h)
    cat <<EOF
usage: remote-release.sh <command> [args]

Commands:
  deploy <archive>     Extract and verify release archive
  status               Show Compose status
  logs [service]       Show logs
  verify               Run verification
  stop                 Stop services
EOF
    ;;

  *)
    die "unknown command: $1"
    ;;
esac
