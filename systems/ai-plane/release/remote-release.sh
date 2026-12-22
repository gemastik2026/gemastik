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
compose_project="faishal-gemastik-ai-plane"
builder_name="gemastik-ai-plane-builder"

die() { printf '%s\n' "$*" >&2; exit 64; }

[[ "$root" != "/" && "$root" != "$HOME" && "$(basename "$root")" == "gemastik-ai-plane" ]] \
  || die "invalid root: $root"

compose_current() {
  [[ -L "$current" && -d "$current" ]] || die "current release not found"
  AI_PLANE_HOME="$root" \
  AI_PLANE_ENV_FILE="$config/ai-plane.env" \
  docker compose \
    --env-file "$config/ai-plane.env" \
    -f "$current/systems/ai-plane/compose.yml" \
    -p "$compose_project" \
    "$@"
}

compose_for() {
  local release_path="$1"
  shift
  local commit
  commit="$(basename "$release_path")"
  AI_PLANE_HOME="$root" \
  AI_PLANE_RELEASE_SHA="$commit" \
  AI_PLANE_ENV_FILE="$config/ai-plane.env" \
  docker compose \
    --env-file "$config/ai-plane.env" \
    -f "$release_path/systems/ai-plane/compose.yml" \
    -p "$compose_project" \
    "$@"
}

docker_artifacts() {
  local release_path="$1"
  shift
  set -a
  [[ -f "$config/ai-plane.env" ]] && source "$config/ai-plane.env"
  set +a
  python3 "$release_path/systems/ai-plane/release/docker_artifacts.py" "$@"
}

ensure_state_dirs() {
  mkdir -p "$releases" "$config" "$data/postgres" "$data/lightrag" \
    "$data/models/mineru-pipeline" "$data/models/bge-reranker-v2-m3" \
    "$backups" "$logs" "$state" "$root/bin" "$root/cloudflare-access" "$root/tools"
  chmod -R a+rX "$data/models" 2>/dev/null || true
}

resolve_commit() {
  local path="$1"
  if [[ -f "$path/RELEASE_COMMIT" ]]; then
    cat "$path/RELEASE_COMMIT"
  else
    basename "$path"
  fi
}

read_env_value() {
  local key="$1" env_file="$config/ai-plane.env"
  [[ -f "$env_file" ]] || return 0
  sed -n "s/^${key}=//p" "$env_file" | tail -1
}

prepare_runtime_state() {
  local release_path="$1"
  local commit slot uid_value gid_value
  commit="$(resolve_commit "$release_path")"
  slot="$(read_env_value AI_PLANE_INDEX_SLOT)"
  slot="${slot:-default}"
  [[ "$slot" =~ ^[A-Za-z0-9._-]+$ ]] || die "invalid AI_PLANE_INDEX_SLOT: $slot"
  uid_value="$(read_env_value AI_PLANE_UID)"
  uid_value="${uid_value:-${AI_PLANE_UID:-1000}}"
  gid_value="$(read_env_value AI_PLANE_GID)"
  gid_value="${gid_value:-${AI_PLANE_GID:-1000}}"
  [[ "$uid_value" =~ ^[0-9]+$ && "$gid_value" =~ ^[0-9]+$ ]] \
    || die "AI_PLANE_UID and AI_PLANE_GID must be numeric"
  mkdir -p "$data/index-slots/$slot/lightrag" "$data/index-slots/$slot/postgres" "$data/mineru-api"
  compose_for "$release_path" run --rm --no-deps --user 0 --entrypoint sh \
    lightrag-postgres -c 'chown 999:999 /var/lib/postgresql/data && chmod 700 /var/lib/postgresql/data'
  docker run --rm --user 0 --entrypoint /usr/bin/chown \
    -v "$data/index-slots/$slot/lightrag:/lightrag" \
    -v "$data/mineru-api:/mineru" \
    "gemastik/lightrag-postgres:$commit" -R "$uid_value:$gid_value" /lightrag /mineru
}

capture_old_current() {
  if [[ -L "$current" ]]; then
    local resolved
    resolved="$(readlink -f "$current" 2>/dev/null || true)"
    if [[ -n "$resolved" && -d "$resolved" ]]; then
      echo "$resolved"
    fi
  fi
}

deploy_release() {
  local archive="$1"
  local commit target old_current old_commit

  ensure_state_dirs

  exec 200>"$state/release.lock"
  flock -n 200 || die "another release operation is running"

  tmpdir="$(mktemp -d "$releases/.extract.XXXXXX")"
  trap 'rm -rf "$tmpdir"' EXIT
  tar -xf "$archive" -C "$tmpdir" --no-same-owner --no-same-permissions

  commit="$(cat "$tmpdir/RELEASE_COMMIT")"
  [[ "$commit" =~ ^[a-f0-9]{40}$ ]] || die "invalid RELEASE_COMMIT"
  target="$releases/$commit"
  [[ ! -d "$target" ]] || die "release $commit already exists"

  ( cd "$tmpdir" && sha256sum --check RELEASE_MANIFEST.sha256 ) \
    || die "release manifest checksum failed"

  mv "$tmpdir" "$target"
  trap '' EXIT

  echo "deploy: extracted release $commit"

  old_current="$(capture_old_current)"
  old_commit=""
  [[ -n "$old_current" ]] && old_commit="$(basename "$old_current")"

  mkdir -p "$logs/$commit"

  echo "deploy: validating compose config..."
  compose_for "$target" config >/dev/null 2>&1 || die "compose config validation failed"

  echo "{\"timestamp\":\"$(date -Iseconds)\",\"step\":\"before\"}" > "$logs/$commit/disk-before.json"
  df -BG "$root" >> "$logs/$commit/disk-before.json" 2>/dev/null || true

  echo "deploy: running preflight..."
  rc=0
  docker_artifacts "$target" preflight \
    --lock "$target/systems/ai-plane/models.lock.json" \
    --root "$root" \
    --report "$state/preflight-$commit.json" || rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "deploy: preflight failed (exit $rc)"
    exit $rc
  fi
  echo "deploy: preflight passed"

  docker_artifacts "$target" resolve-lock \
    --lock "$target/systems/ai-plane/models.lock.json"

  echo "deploy: pulling compose images..."
  compose_for "$target" pull 2>&1 || true

  echo "deploy: building project images..."
  docker buildx create --name "$builder_name" --driver docker-container --bootstrap 2>/dev/null || true
  docker buildx use "$builder_name"
  compose_for "$target" build --pull 2>&1 || true

  echo "{\"timestamp\":\"$(date -Iseconds)\",\"step\":\"after-acquire\"}" > "$logs/$commit/disk-after-acquire.json"
  df -BG "$root" >> "$logs/$commit/disk-after-acquire.json" 2>/dev/null || true

  prepare_runtime_state "$target"

  echo "deploy: starting candidate..."
  compose_for "$target" up -d --remove-orphans --wait 2>&1 || {
    rc=$?
    echo "deploy: candidate startup failed"
    exit $rc
  }
  echo "deploy: candidate started"

  echo "deploy: running verification..."
  export AI_PLANE_HOME="$root"
  export AI_PLANE_RELEASE_SHA="$commit"

  if [[ -n "${AI_PLANE_TEST_VERIFY_EXIT:-}" ]]; then
    if [[ "$AI_PLANE_TEST_VERIFY_EXIT" != "0" ]]; then
      echo "deploy: verification FAILED (test hook)"
      compose_for "$target" down 2>/dev/null || true
      if [[ -n "$old_current" && -d "$old_current" ]]; then
        echo "deploy: restoring old release $old_commit"
        compose_for "$old_current" up -d --remove-orphans --wait 2>/dev/null || true
      fi
      exit 66
    fi
    echo "deploy: verification passed (test hook)"
  else
    if ! "$target/systems/ai-plane/release/verify-release.sh" "$target"; then
      echo "deploy: verification FAILED"
      compose_for "$target" down 2>/dev/null || true
      if [[ -n "$old_current" && -d "$old_current" ]]; then
        echo "deploy: restoring old release $old_commit"
        compose_for "$old_current" up -d --remove-orphans --wait 2>/dev/null || true
      fi
      exit 66
    fi
  fi
  echo "deploy: verification passed"

  compose_json="$logs/$commit/compose-config.json"
  compose_for "$target" config --format json > "$compose_json" 2>/dev/null || true
  docker_artifacts "$target" record-active \
    --compose-json "$compose_json" \
    --state-dir "$state"
  echo "deploy: active images recorded"

  local next_link="$root/.current.$commit"
  ln -s "releases/$commit" "$next_link"
  mv -Tf "$next_link" "$current"
  echo "deploy: switched current to $commit"

  echo "deploy: running cleanup..."
  docker_artifacts "$target" cleanup-plan \
    --state-dir "$state" \
    --releases-dir "$releases" || true

  docker_artifacts "$target" cleanup \
    --state-dir "$state" \
    --releases-dir "$releases" || true

  docker buildx prune --builder "$builder_name" --force 2>/dev/null || true

  echo "{\"timestamp\":\"$(date -Iseconds)\",\"step\":\"after-cleanup\"}" > "$logs/$commit/disk-after-cleanup.json"
  df -BG "$root" >> "$logs/$commit/disk-after-cleanup.json" 2>/dev/null || true

  echo "deploy: release $commit active and cleaned"
}

retry_release() {
  local commit="$1"
  local target="$releases/$commit"

  [[ "$commit" =~ ^[a-f0-9]{40}$ ]] || die "retry requires a 40-character commit"
  [[ -d "$target" ]] || die "release directory not found: $target"

  if [[ -L "$current" ]]; then
    local cur
    cur="$(basename "$(readlink -f "$current" 2>/dev/null)" 2>/dev/null || true)"
    [[ "$cur" != "$commit" ]] || die "cannot retry active release $commit"
  fi

  echo "retry: reusing retained candidate $commit"
  mkdir -p "$logs/$commit" "$state"

  exec 200>"$state/release.lock"
  flock -n 200 || die "another release operation is running"

  ( cd "$target" && sha256sum --check RELEASE_MANIFEST.sha256 ) \
    || die "retry: release manifest checksum failed for $commit"

  local old_current
  old_current="$(capture_old_current)"
  local old_commit=""
  [[ -n "$old_current" ]] && old_commit="$(basename "$old_current")"

  echo "retry: running preflight..."
  docker_artifacts "$target" preflight \
    --lock "$target/systems/ai-plane/models.lock.json" \
    --root "$root" \
    --report "$state/preflight-$commit.json" || {
    rc=$?
    echo "retry: preflight failed (exit $rc)"
    exit $rc
  }

  docker_artifacts "$target" resolve-lock \
    --lock "$target/systems/ai-plane/models.lock.json"

  compose_for "$target" pull 2>&1 || true

  docker buildx create --name "$builder_name" --driver docker-container --bootstrap 2>/dev/null || true
  docker buildx use "$builder_name"
  compose_for "$target" build --pull 2>&1 || true

  prepare_runtime_state "$target"

  compose_for "$target" up -d --remove-orphans --wait 2>&1 || {
    rc=$?
    echo "retry: candidate startup failed"
    exit $rc
  }

  export AI_PLANE_HOME="$root"
  export AI_PLANE_RELEASE_SHA="$commit"

  if [[ -n "${AI_PLANE_TEST_VERIFY_EXIT:-}" ]]; then
    if [[ "$AI_PLANE_TEST_VERIFY_EXIT" != "0" ]]; then
      echo "retry: verification FAILED (test hook)"
      compose_for "$target" down 2>/dev/null || true
      if [[ -n "$old_current" && -d "$old_current" ]]; then
        echo "retry: restoring old release $old_commit"
        compose_for "$old_current" up -d --remove-orphans --wait 2>/dev/null || true
      fi
      exit 66
    fi
    echo "retry: verification passed (test hook)"
  elif ! "$target/systems/ai-plane/release/verify-release.sh" "$target"; then
    echo "retry: verification FAILED"
    compose_for "$target" down 2>/dev/null || true
    if [[ -n "$old_current" && -d "$old_current" ]]; then
      echo "retry: restoring old release $old_commit"
      compose_for "$old_current" up -d --remove-orphans --wait 2>/dev/null || true
    fi
    exit 66
  fi
  echo "retry: verification passed"

  compose_json="$logs/$commit/compose-config.json"
  compose_for "$target" config --format json > "$compose_json" 2>/dev/null || true
  docker_artifacts "$target" record-active \
    --compose-json "$compose_json" \
    --state-dir "$state"

  local next_link="$root/.current.$commit"
  ln -s "releases/$commit" "$next_link"
  mv -Tf "$next_link" "$current"
  echo "retry: switched current to $commit"

  docker_artifacts "$target" cleanup-plan \
    --state-dir "$state" \
    --releases-dir "$releases" || true
  docker_artifacts "$target" cleanup \
    --state-dir "$state" \
    --releases-dir "$releases" || true
  docker buildx prune --builder "$builder_name" --force 2>/dev/null || true

  echo "retry: release $commit active and cleaned"
}

run_cleanup() {
  mkdir -p "$state"
  exec 200>"$state/release.lock"
  flock -n 200 || die "another release operation is running"

  local pypath=""
  if [[ -L "$current" && -d "$current" ]]; then
    pypath="$current"
  else
    local first_release
    first_release="$(ls -d "$releases"/*/ 2>/dev/null | head -1 || true)"
    [[ -n "$first_release" ]] || die "no releases found for cleanup"
    pypath="$first_release"
  fi

  docker_artifacts "$pypath" cleanup-plan \
    --state-dir "$state" \
    --releases-dir "$releases" || true
  docker_artifacts "$pypath" cleanup \
    --state-dir "$state" \
    --releases-dir "$releases" || true
  docker buildx prune --builder "$builder_name" --force 2>/dev/null || true

  echo "cleanup: complete"
}

abandon_release() {
  local commit="$1"
  local target="$releases/$commit"

  [[ "$commit" =~ ^[a-f0-9]{40}$ ]] || die "abandon requires a 40-character commit"
  [[ -d "$target" ]] || die "release directory not found: $target"

  if [[ -L "$current" ]]; then
    local cur
    cur="$(basename "$(readlink -f "$current" 2>/dev/null)" 2>/dev/null || true)"
    [[ "$cur" != "$commit" ]] || die "cannot abandon active release $commit"
  fi

  echo "abandon: $commit"
  echo "  directory: $target"
  echo "  images: (managed image cleanup skipped)"

  rm -rf -- "$target"
  echo "abandon: removed $target"
}

commit_hex() { [[ "$1" =~ ^[a-f0-9]{40}$ ]]; }

case "${1:-help}" in
  deploy)
    archive="${2:-}"
    [[ -n "$archive" && -f "$archive" ]] || die "usage: deploy /path/to/release.tar"
    deploy_release "$archive"
    ;;

  retry)
    commit="${2:-}"
    commit_hex "$commit" || die "usage: retry <40-char-commit>"
    retry_release "$commit"
    ;;

  cleanup)
    run_cleanup
    ;;

  abandon)
    commit="${2:-}"
    commit_hex "$commit" || die "usage: abandon <40-char-commit>"
    abandon_release "$commit"
    ;;

  status)
    cd "$root" 2>/dev/null || die "no release directory"
    if [[ -L "$current" ]]; then
      echo "current release: $(basename "$(readlink -f "$current")")"
    fi
    if command -v docker &>/dev/null && compose_current ps --format json 2>/dev/null; then
      :
    else
      echo "AI plane not running"
    fi
    ;;

  logs)
    service="${2:-}"
    if [[ -n "$service" ]]; then
      compose_current logs --tail=100 "$service" 2>/dev/null \
        || echo "service not found: $service"
    else
      compose_current logs --tail=50 2>/dev/null \
        || echo "AI plane not running"
    fi
    ;;

  verify)
    if command -v docker &>/dev/null && compose_current ps --format json &>/dev/null; then
      export AI_PLANE_HOME="$root"
      export AI_PLANE_RELEASE_SHA="$(resolve_commit "$(readlink -f "$current")")"
      "$current/systems/ai-plane/release/verify-release.sh" "$(readlink -f "$current")"
    else
      die "AI plane is not running"
    fi
    ;;

  stop)
    cd "$root" 2>/dev/null || true
    compose_current down 2>/dev/null || true
    echo "AI plane stopped"
    ;;

  help|--help|-h)
    cat <<EOF
usage: remote-release.sh <command> [args]

Commands:
  deploy <archive>     Extract, verify, start, and activate release
  retry <commit>       Reverify and reactivate a retained candidate
  cleanup              Remove stale artifacts for active release
  abandon <commit>     Remove a failed candidate directory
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
