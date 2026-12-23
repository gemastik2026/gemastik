#!/usr/bin/env bats

setup() {
  export BATS_DOCKER_LOG="$BATS_TEST_TMPDIR/docker.log"
  export BATS_STUB_BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BATS_STUB_BIN"

  cat > "$BATS_STUB_BIN/docker" <<'STUB'
#!/usr/bin/env bash
full="$*"
echo "$(date -Iseconds) docker $full" >> "${BATS_DOCKER_LOG}"
if [[ "$full" == *" up -d"* && -n "${BATS_FAIL_UP_COMMIT:-}" && "$full" == *"$BATS_FAIL_UP_COMMIT"* ]]; then
  echo "simulated startup failure" >&2
  exit 17
fi
if [[ "$full" == *" build "* && "${BATS_FAIL_BUILD:-}" == "1" ]]; then
  echo "simulated build failure" >&2
  exit 19
fi


if [[ "$full" == *"ps -q"* ]]; then
  for arg in "$@"; do
    case "$arg" in
      firecrawl-api|firecrawl-playwright|firecrawl-redis|firecrawl-rabbitmq|firecrawl-postgres|lightrag-adapter|lightrag-postgres|mineru-api|ai-inference)
        echo "container-$arg" && exit 0 ;;
    esac
  done
  exit 0
fi
if [[ "$full" == *"ps --format json"* ]]; then
  cat <<'J'
{"Name":"firecrawl-api","Status":"running","Health":"healthy"}
{"Name":"firecrawl-playwright","Status":"running","Health":"healthy"}
{"Name":"firecrawl-redis","Status":"running","Health":"healthy"}
{"Name":"firecrawl-rabbitmq","Status":"running","Health":"healthy"}
{"Name":"firecrawl-postgres","Status":"running","Health":"healthy"}
{"Name":"lightrag-adapter","Status":"running","Health":"healthy"}
{"Name":"lightrag-postgres","Status":"running","Health":"healthy"}
{"Name":"mineru-api","Status":"running","Health":"healthy"}
{"Name":"ai-inference","Status":"running","Health":"healthy"}
J
  exit 0
fi
if [[ "$full" == *"port firecrawl-api 3002"* ]]; then echo "127.0.0.1:${FIRECRAWL_HOST_PORT:-3002}"; exit 0; fi
if [[ "$full" == *"config --format json"* ]]; then
  cat <<'J'
{"services":{"firecrawl-api":{"image":"ghcr.io/firecrawl/firecrawl@sha256:4749476b5def369906546e4dbe2c8e767559173635cac5d4a6b26e1ea42dbc46"},"firecrawl-playwright":{"image":"ghcr.io/firecrawl/playwright-service@sha256:bd504f4f1068bbba36599bea38f4971d4d2e6b09a030a8b19baf0021ddbaedbc"},"firecrawl-redis":{"image":"redis@sha256:0302cccee2b2043e61b497c8f4075467c5f7ba27a9f38be7e092634f2734baed"},"firecrawl-rabbitmq":{"image":"rabbitmq@sha256:85908ad0de1dc0668114e9549c4a0ade7af92351c7b0e5608bdcc1e016fe1d26"},"firecrawl-postgres":{"image":"postgres@sha256:589f3b24f30e60a2b33f79543ed51c8f897589bcde5c59f4dc0e814551eeeb0f"},"lightrag-adapter":{"image":"gemastik/lightrag-adapter:testcommit"},"lightrag-postgres":{"image":"gemastik/lightrag-postgres:testcommit"},"mineru-api":{"image":"gemastik/mineru:testcommit"},"ai-inference":{"image":"gemastik/mineru:testcommit"}}}
J
  exit 0
fi
if [[ "$full" == *" config "* ]]; then exit 0; fi
if [[ "$full" == *"image inspect"* ]]; then
  if [[ "$full" == *"{{.Id}}"* ]]; then echo "sha256:testimageid0000000000000000000000000000000000000000000000000000"; fi
  exit 0
fi
if [[ "$full" == *"inspect"* ]]; then
  if [[ "$full" == *"State.Status"* ]]; then echo "running"; exit 0; fi
  if [[ "$full" == *"State.Health.Status"* ]]; then echo "healthy"; exit 0; fi
  if [[ "$full" == *"Config.Image"* ]]; then echo "ghcr.io/firecrawl/firecrawl@sha256:4749476b5def369906546e4dbe2c8e767559173635cac5d4a6b26e1ea42dbc46"; exit 0; fi
  if [[ "$full" == *"Config.Cmd"* ]]; then echo '["node","dist/src/harness.js","--start-docker"]'; exit 0; fi
  if [[ "$full" == *"MINERU_DEVICE_MODE=cuda"* ]]; then echo "cuda"; exit 0; fi
  if [[ "$full" == *"Config.Env"* ]]; then echo '["HOST=0.0.0.0","PORT=3002"]'; exit 0; fi
  if [[ "$full" == *"NetworkSettings.Ports"* ]]; then
    if [[ "$full" == *"container-firecrawl-api"* ]]; then echo "map[3002/tcp:[{127.0.0.1 3002}]]"; fi
    exit 0
  fi
  if [[ "$full" == *"DeviceRequests"* ]]; then echo '[{"Driver":"nvidia","DeviceIDs":["1"],"Capabilities":[["gpu"]]}]'; exit 0; fi
  if [[ "$full" == *"Mounts"* ]]; then
    if [[ "$full" == *"json"* ]]; then
      echo '[{"Destination":"/var/lib/postgresql/data","Source":"'"${AI_PLANE_HOME}"'/data/firecrawl-postgres"}]'
    else
      echo "${AI_PLANE_HOME}/data/firecrawl-postgres"
    fi
    exit 0
  fi
  if [[ "$full" == *"org.opencontainers.image.revision"* ]]; then echo "${AI_PLANE_RELEASE_SHA:-testcommit}"; exit 0; fi
  exit 0
fi
exit 0
STUB
  chmod +x "$BATS_STUB_BIN/docker"

  cat > "$BATS_STUB_BIN/curl" <<'STUB'
#!/usr/bin/env bash
echo "$(date -Iseconds) curl $*" >> "${BATS_DOCKER_LOG}"
exit 0
STUB
  chmod +x "$BATS_STUB_BIN/curl"

  export PATH="$BATS_STUB_BIN:$PATH"
  export FIRECRAWL_POSTGRES_PASSWORD="this-is-a-long-password-that-is-at-least-32-chars!!"
  export FIRECRAWL_BULL_AUTH_KEY="this-is-another-long-secret-that-is-at-least-32!!"
}

setup_models() {
  local root="$HOME/gemastik-ai-plane"
  local lock="$BATS_TEST_DIRNAME/../models.lock.json"
  local snapshot="$root/data/models/mineru-pipeline/snapshots/27bffb795f8e3f15c320c6fc6e52f3f48f91a526"
  mkdir -p "$snapshot" "$root/data/models/bge-reranker-v2-m3"
  python3 -c 'import json,sys; lock=json.load(open(sys.argv[1])); [print(info["bytes"], name) for name,info in lock["mineru"]["files"].items()]' "$lock" |
    while read -r size relative; do
      mkdir -p "$snapshot/$(dirname "$relative")"
      truncate -s "$size" "$snapshot/$relative"
    done
}

make_archive() {
  local output="$1"
  local commit="${2:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
  local stage
  stage="$(mktemp -d)"
  mkdir -p "$stage/systems/ai-plane/release"
  release_base="$BATS_TEST_DIRNAME/../.."
  cp "$release_base/compose.yml" "$stage/systems/ai-plane/"
  cp "$release_base/compose.firecrawl.yml" "$stage/systems/ai-plane/"
  cp "$release_base/models.lock.json" "$stage/systems/ai-plane/"
  cp "$release_base/release/docker_artifacts.py" "$stage/systems/ai-plane/release/"
  cp "$release_base/release/preflight.py" "$stage/systems/ai-plane/release/"
  cat > "$stage/systems/ai-plane/release/sync-models.py" <<'STUB'
#!/usr/bin/env python3
import sys
sys.exit(int(__import__("os").environ.get("BATS_SYNC_EXIT", "0")))
STUB
  cat > "$stage/systems/ai-plane/release/verify-runtime-models.py" <<'STUB'
#!/usr/bin/env python3
import sys
sys.exit(int(__import__("os").environ.get("BATS_MODELS_VERIFY_EXIT", "0")))
STUB
  cat > "$stage/systems/ai-plane/release/verify-release.sh" <<'STUB'
#!/usr/bin/env bash
exit "${BATS_VERIFY_EXIT:-0}"
STUB
  chmod +x "$stage/systems/ai-plane/release/"*.py "$stage/systems/ai-plane/release/verify-release.sh"
  echo "$commit" > "$stage/RELEASE_COMMIT"
  ( cd "$stage" && find systems/ai-plane -type f -print0 | sort -z | xargs -0 sha256sum > RELEASE_MANIFEST.sha256 )
  tar -cf "$output" -C "$stage" .
  rm -rf "$stage"
}

make_prior_release() {
  local root="$1"
  local commit="$2"
  local dir="$root/releases/$commit"
  mkdir -p "$dir/systems/ai-plane/release"
  echo "$commit" > "$dir/RELEASE_COMMIT"
  ln -sf "releases/$commit" "$root/current"
}

@test "1: archive contains firecrawl compose and lock files" {
  skip_unless_git
  git clone --quiet --no-local --depth=1 "$(git rev-parse --show-toplevel)" "$BATS_TEST_TMPDIR/repo"
  cd "$BATS_TEST_TMPDIR/repo"
  run scripts/ai-plane-release package \
    "--output" "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  run tar -tf "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  [[ "$output" == *"systems/ai-plane/"* ]]
  [[ "$output" == *"systems/ai-plane/compose.firecrawl.yml"* ]]
  [[ "$output" == *"systems/ai-plane/models.lock.json"* ]]
  [[ "$output" == *"contracts/lightrag-adapter-v1.openapi.yaml"* ]]
  [[ "$output" != *"systems/platform/web/"* ]]
  [[ "$output" != *".env" ]]
  [[ "$output" != *"systems/ai-plane/tests/"* ]]
  [[ "$output" != *"compose.test.yml"* ]]
  [[ "$output" != *"mineru_gpu_check.py"* ]] || [[ "$output" == *"mineru/mineru_gpu_check.py"* ]]
}

@test "2: preflight rejection never pulls, builds, starts, or switches current" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export FIRECRAWL_POSTGRES_PASSWORD="replace-with-at-least-32-random-characters"
  export FIRECRAWL_BULL_AUTH_KEY="replace-with-a-different-32-character-random-secret"
  make_archive "$BATS_TEST_TMPDIR/release.tar"

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy \
    "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -ne 0 ]
  [ ! -L "$HOME/gemastik-ai-plane/current" ]

  if [[ -f "$BATS_DOCKER_LOG" ]]; then
    log_content="$(cat "$BATS_DOCKER_LOG")"
    ! grep -q "pull" <<<"$log_content" || false
    ! grep -q "build" <<<"$log_content" || false
    ! grep -qE "compose.*(up|start)" <<<"$log_content" || false
  fi
}

@test "3: failed verification restores prior runtime, retains candidate" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export BATS_VERIFY_EXIT=1
  root="$HOME/gemastik-ai-plane"
  setup_models

  prior="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  mkdir -p "$root/releases/$prior/systems/ai-plane/release"
  echo "$prior" > "$root/releases/$prior/RELEASE_COMMIT"
  ln -sf "releases/$prior" "$root/current"

  > "$BATS_DOCKER_LOG"
  make_archive "$BATS_TEST_TMPDIR/release.tar" \
    "cccccccccccccccccccccccccccccccccccccccc"
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy \
    "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 66 ]

  [[ "$(readlink "$root/current")" == "releases/$prior" ]]

  [ -d "$root/releases/cccccccccccccccccccccccccccccccccccccccc" ]

  [[ "$(cat "$BATS_DOCKER_LOG")" == *"compose"*"up"* ]]
}

@test "4: successful verification records images before switching current" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export BATS_VERIFY_EXIT=0
  root="$HOME/gemastik-ai-plane"
  setup_models

  > "$BATS_DOCKER_LOG"
  make_archive "$BATS_TEST_TMPDIR/release.tar" \
    "dddddddddddddddddddddddddddddddddddddddd"
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy \
    "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]

  [[ "$(readlink "$root/current")" == \
    "releases/dddddddddddddddddddddddddddddddddddddddd" ]]

  [ -f "$root/state/active-images.json" ]

  ls "$root/logs/dddddddddddddddddddddddddddddddddddddddd/compose-config.json"

  [[ "$(cat "$BATS_DOCKER_LOG")" == *"builder"*"prune"* ]]
}

@test "5: retry <commit> reuses retained failed candidate" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export BATS_VERIFY_EXIT=0
  root="$HOME/gemastik-ai-plane"
  setup_models

  commit="eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
  retry_dir="$root/releases/$commit"
  mkdir -p "$retry_dir/systems/ai-plane/release"
  release_base="$BATS_TEST_DIRNAME/../.."
  cp "$release_base/compose.yml" "$retry_dir/systems/ai-plane/"
  cp "$release_base/compose.firecrawl.yml" "$retry_dir/systems/ai-plane/"
  cp "$release_base/models.lock.json" "$retry_dir/systems/ai-plane/"
  cp "$release_base/release/docker_artifacts.py" "$retry_dir/systems/ai-plane/release/"
  cp "$release_base/release/preflight.py" "$retry_dir/systems/ai-plane/release/"
  cat > "$retry_dir/systems/ai-plane/release/sync-models.py" <<'STUB'
#!/usr/bin/env python3
import sys
sys.exit(0)
STUB
  cat > "$retry_dir/systems/ai-plane/release/verify-runtime-models.py" <<'STUB'
#!/usr/bin/env python3
import sys
sys.exit(0)
STUB
  cat > "$retry_dir/systems/ai-plane/release/verify-release.sh" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
  chmod +x "$retry_dir/systems/ai-plane/release/"*.py "$retry_dir/systems/ai-plane/release/verify-release.sh"
  echo "$commit" > "$retry_dir/RELEASE_COMMIT"
  ( cd "$retry_dir" && find systems/ai-plane -type f -print0 | sort -z | xargs -0 sha256sum > RELEASE_MANIFEST.sha256 )

  > "$BATS_DOCKER_LOG"
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" retry "$commit"
  [ "$status" -eq 0 ]

  [[ "$(readlink "$root/current")" == "releases/$commit" ]]
}

@test "6: cleanup removes stale releases but keeps active" {
  export HOME="$BATS_TEST_TMPDIR/home"
  root="$HOME/gemastik-ai-plane"

  active="ffffffffffffffffffffffffffffffffffffffff"
  stale1="1111111111111111111111111111111111111111"
  stale2="2222222222222222222222222222222222222222"

  mkdir -p "$root/releases/$active/systems/ai-plane/release"
  release_base="$BATS_TEST_DIRNAME/../.."
  cp "$release_base/release/docker_artifacts.py" \
    "$root/releases/$active/systems/ai-plane/release/"
  mkdir -p "$root/releases/$stale1"
  mkdir -p "$root/releases/$stale2"
  ln -sf "releases/$active" "$root/current"

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" cleanup
  [ "$status" -eq 0 ]

  [ -d "$root/releases/$active" ]
  [ ! -d "$root/releases/$stale1" ]
  [ ! -d "$root/releases/$stale2" ]
}

@test "7: abandon <commit> removes only that failed candidate" {
  export HOME="$BATS_TEST_TMPDIR/home"
  root="$HOME/gemastik-ai-plane"
  mkdir -p "$root/releases"/{aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb}
  ln -sf "releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "$root/current"

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon \
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  [ "$status" -eq 0 ]

  [ -d "$root/releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ]
  [ ! -d "$root/releases/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" ]
}

@test "8: abandon rejects active, non-hex, or missing commits" {
  export HOME="$BATS_TEST_TMPDIR/home"
  root="$HOME/gemastik-ai-plane"
  mkdir -p "$root/releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  ln -sf "releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "$root/current"

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon \
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  [ "$status" -ne 0 ]

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon "not-a-hex"
  [ "$status" -ne 0 ]

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon \
    "cccccccccccccccccccccccccccccccccccccccc"
  [ "$status" -ne 0 ]
}

@test "9: startup failure restores previous release and keeps current" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export BATS_VERIFY_EXIT=1
  root="$HOME/gemastik-ai-plane"
  setup_models
  prior="abababababababababababababababababababab"
  candidate="cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"
  mkdir -p "$root/releases/$prior/systems/ai-plane/release"
  echo "$prior" > "$root/releases/$prior/RELEASE_COMMIT"
  ln -sf "releases/$prior" "$root/current"
  make_archive "$BATS_TEST_TMPDIR/release.tar" "$candidate"
  > "$BATS_DOCKER_LOG"
  BATS_FAIL_UP_COMMIT="$candidate" run \
    "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 17 ]
  [[ "$(readlink "$root/current")" == "releases/$prior" ]]
  [[ "$(cat "$BATS_DOCKER_LOG")" == *"$prior/systems/ai-plane/compose.yml"*"up -d"* ]]
}

@test "10: build failure does not switch current" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export BATS_VERIFY_EXIT=0
  root="$HOME/gemastik-ai-plane"
  setup_models
  make_archive "$BATS_TEST_TMPDIR/release.tar" "efefefefefefefefefefefefefefefefefefefef"
  > "$BATS_DOCKER_LOG"
  BATS_FAIL_BUILD=1 run \
    "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -ne 0 ]
  [ ! -L "$root/current" ]
  ! grep -qE "compose.*( up | start )" "$BATS_DOCKER_LOG"
}

@test "11: concurrent release operation is refused" {
  export HOME="$BATS_TEST_TMPDIR/home"
  root="$HOME/gemastik-ai-plane"
  mkdir -p "$root/state" "$root/releases"
  make_archive "$BATS_TEST_TMPDIR/release.tar" "1212121212121212121212121212121212121212"
  exec 9>"$root/state/release.lock"
  flock 9
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy "$BATS_TEST_TMPDIR/release.tar"
  exec 9>&-
  [ "$status" -ne 0 ]
  [ ! -L "$root/current" ]
}

skip_unless_git() {
  git rev-parse --git-dir >/dev/null 2>&1 || skip "not in a git repository"
}

@test "preflight fails with no arguments" {
  run python3 "$BATS_TEST_DIRNAME/../../release/preflight.py"
  [ "$status" -ne 0 ]
}

@test "start-candidate rejects non-hex slot" {
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" start-candidate "not-a-hex-string"
  [ "$status" -ne 0 ]
}

@test "start-candidate rejects short slot" {
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" start-candidate "abc123"
  [ "$status" -ne 0 ]
}

@test "12: deploy honors AI_PLANE_COMPOSE_PROJECT override" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export AI_PLANE_COMPOSE_PROJECT="isolated-project"
  export BATS_VERIFY_EXIT=0
  root="$HOME/gemastik-ai-plane"
  setup_models
  make_archive "$BATS_TEST_TMPDIR/release.tar" "1313131313131313131313131313131313131313"
  > "$BATS_DOCKER_LOG"
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  grep -q -- " -p isolated-project " "$BATS_DOCKER_LOG"
  grep -q -- "label=com.docker.compose.project=isolated-project" "$BATS_DOCKER_LOG"
  ! grep -q -- "-p faishal-gemastik-ai-plane" "$BATS_DOCKER_LOG"
  ! grep -q -- "label=com.docker.compose.project=faishal-gemastik-ai-plane" "$BATS_DOCKER_LOG"
}

@test "13: verify-release honors project and port overrides" {
  export HOME="$BATS_TEST_TMPDIR/home"
  export AI_PLANE_HOME="$BATS_TEST_TMPDIR/ai-plane-home"
  export AI_PLANE_COMPOSE_PROJECT="isolated-proof"
  export AI_PLANE_ADAPTER_PORT="59621"
  export FIRECRAWL_HOST_PORT="53002"
  unset AI_PLANE_RELEASE_SHA
  unset AI_PLANE_ENV_FILE
  > "$BATS_DOCKER_LOG"
  run "$BATS_TEST_DIRNAME/../../release/verify-release.sh"
  [ "$status" -eq 0 ]
  grep -q -- " -p isolated-proof " "$BATS_DOCKER_LOG"
  grep -q -- "curl .*http://127.0.0.1:59621/health" "$BATS_DOCKER_LOG"
  grep -q -- "curl .*http://127.0.0.1:53002/" "$BATS_DOCKER_LOG"
  ! grep -q -- "127.0.0.1:9621" "$BATS_DOCKER_LOG"
  ! grep -q -- "127.0.0.1:3002" "$BATS_DOCKER_LOG"
  ! grep -q -- "-p faishal-gemastik-ai-plane" "$BATS_DOCKER_LOG"
}
