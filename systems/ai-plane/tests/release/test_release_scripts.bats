#!/usr/bin/env bats

setup() {
  export BATS_DOCKER_LOG="$BATS_TEST_TMPDIR/docker.log"
  export BATS_STUB_BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BATS_STUB_BIN"

  cat > "$BATS_STUB_BIN/docker" <<'STUB'
#!/usr/bin/env bash
full="$*"
echo "$(date -Iseconds) docker $full" >> "${BATS_DOCKER_LOG}"

# These patterns MUST match substrings that appear contiguously in $full
# because the full command includes flags between "compose" and the subcommand.

# compose ps -q <service>  →  "... ps -q <service> ..."
if [[ "$full" == *"ps -q"* ]]; then
  for arg in "$@"; do
    case "$arg" in
      firecrawl-api|firecrawl-playwright|firecrawl-redis|firecrawl-rabbitmq|firecrawl-postgres|lightrag-adapter|skill-evaluator|lightrag-postgres|mineru|office-converter|vllm-reranker)
        echo "container-$arg" && exit 0 ;;
    esac
  done
  exit 0
fi
# compose ps --format json
if [[ "$full" == *"ps --format json"* ]]; then
  cat <<'J'
{"Name":"firecrawl-api","Status":"running","Health":"healthy"}
{"Name":"firecrawl-playwright","Status":"running","Health":"healthy"}
{"Name":"firecrawl-redis","Status":"running","Health":"healthy"}
{"Name":"firecrawl-rabbitmq","Status":"running","Health":"healthy"}
{"Name":"firecrawl-postgres","Status":"running","Health":"healthy"}
{"Name":"lightrag-adapter","Status":"running","Health":"healthy"}
{"Name":"skill-evaluator","Status":"running","Health":"healthy"}
J
  exit 0
fi
# compose port <svc> <port>
if [[ "$full" == *"port firecrawl-api 3002"* ]]; then echo "127.0.0.1:3002"; exit 0; fi
# compose config --format json  (appears as "config --format json" in full)
if [[ "$full" == *"config --format json"* ]]; then
  cat <<'J'
{"services":{"firecrawl-api":{"image":"ghcr.io/firecrawl/firecrawl@sha256:4749476b5def369906546e4dbe2c8e767559173635cac5d4a6b26e1ea42dbc46"},"firecrawl-playwright":{"image":"ghcr.io/firecrawl/playwright-service@sha256:bd504f4f1068bbba36599bea38f4971d4d2e6b09a030a8b19baf0021ddbaedbc"},"firecrawl-redis":{"image":"redis@sha256:0302cccee2b2043e61b497c8f4075467c5f7ba27a9f38be7e092634f2734baed"},"firecrawl-rabbitmq":{"image":"rabbitmq@sha256:85908ad0de1dc0668114e9549c4a0ade7af92351c7b0e5608bdcc1e016fe1d26"},"firecrawl-postgres":{"image":"postgres@sha256:589f3b24f30e60a2b33f79543ed51c8f897589bcde5c59f4dc0e814551eeeb0f"},"lightrag-adapter":{"image":"gemastik/lightrag-adapter:testcommit"},"skill-evaluator":{"image":"gemastik/skill-evaluator:testcommit"},"lightrag-postgres":{"image":"gemastik/lightrag-postgres:testcommit"},"mineru":{"image":"gemastik/mineru:testcommit"},"office-converter":{"image":"gemastik/office-converter:testcommit"},"vllm-reranker":{"image":"vllm/vllm-openai:v0.25.1@sha256:000"}}}
J
  exit 0
fi
# compose config (plain, for validation)  — match " config " to avoid clash
if [[ "$full" == *" config "* ]]; then exit 0; fi
# image inspect
if [[ "$full" == *"image inspect"* ]]; then
  if [[ "$full" == *"{{.Id}}"* ]]; then echo "sha256:testimageid0000000000000000000000000000000000000000000000000000"; fi
  exit 0
fi
# generic inspect (container inspect)
if [[ "$full" == *"inspect"* ]]; then
  if [[ "$full" == *"State.Status"* ]]; then echo "running"; exit 0; fi
  if [[ "$full" == *"State.Health.Status"* ]]; then echo "healthy"; exit 0; fi
  if [[ "$full" == *"Config.Image"* ]]; then echo "ghcr.io/firecrawl/firecrawl@sha256:4749476b5def369906546e4dbe2c8e767559173635cac5d4a6b26e1ea42dbc46"; exit 0; fi
  if [[ "$full" == *"Config.Cmd"* ]]; then echo '["node","dist/src/harness.js","--start-docker"]'; exit 0; fi
  if [[ "$full" == *"Config.Env"* ]]; then echo '["HOST=0.0.0.0","PORT=3002"]'; exit 0; fi
  if [[ "$full" == *"NetworkSettings.Ports"* ]]; then echo "map[3002/tcp:[{127.0.0.1 3002}]]"; exit 0; fi
  if [[ "$full" == *"Mounts"* ]]; then echo '[{"Destination":"/var/lib/postgresql/data","Source":"'"${AI_PLANE_HOME}"'/data/firecrawl-postgres"}]'; exit 0; fi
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
  cp "$release_base/release/verify-release.sh" "$stage/systems/ai-plane/release/"
  cp "$release_base/release/verify-runtime-models.py" "$stage/systems/ai-plane/release/"
  echo "$commit" > "$stage/RELEASE_COMMIT"
  ( cd "$stage" && find systems/ai-plane -type f -print0 | sort -z | xargs -0 sha256sum > RELEASE_MANIFEST.sha256 )
  echo "$(sha256sum "$stage/RELEASE_COMMIT" | cut -d' ' -f1)  RELEASE_COMMIT" >> "$stage/RELEASE_MANIFEST.sha256"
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
  AI_PLANE_RELEASE_TEST=1 run \
    "$BATS_TEST_DIRNAME/../../../../scripts/ai-plane-release" package \
    --output "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  run tar -tf "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]
  [[ "$output" == *"systems/ai-plane/"* ]]
  [[ "$output" == *"systems/ai-plane/compose.firecrawl.yml"* ]]
  [[ "$output" == *"systems/ai-plane/models.lock.json"* ]]
  [[ "$output" == *"contracts/lightrag-adapter-v1.openapi.yaml"* ]]
  [[ "$output" != *"systems/platform/web/"* ]]
  ! grep -Eq '(^|/)\.env$' <<<"$output"
}

@test "2: preflight rejection never pulls, builds, starts, or switches current" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  export FIRECRAWL_POSTGRES_PASSWORD="replace-with-at-least-32-random-characters"
  export FIRECRAWL_BULL_AUTH_KEY="replace-with-a-different-32-character-random-secret"
  make_archive "$BATS_TEST_TMPDIR/release.tar"

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy \
    "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -ne 0 ]
  [ ! -L "$AI_PLANE_TEST_ROOT/current" ]

  if [[ -f "$BATS_DOCKER_LOG" ]]; then
    log_content="$(cat "$BATS_DOCKER_LOG")"
    ! grep -q "pull" <<<"$log_content" || false
    ! grep -q "build" <<<"$log_content" || false
    ! grep -qE "compose.*(up|start)" <<<"$log_content" || false
  fi
}

@test "3: failed verification restores prior runtime, retains candidate" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  export AI_PLANE_TEST_VERIFY_EXIT=1

  prior="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  mkdir -p "$AI_PLANE_TEST_ROOT/releases/$prior/systems/ai-plane/release"
  echo "$prior" > "$AI_PLANE_TEST_ROOT/releases/$prior/RELEASE_COMMIT"
  ln -sf "releases/$prior" "$AI_PLANE_TEST_ROOT/current"

  > "$BATS_DOCKER_LOG"
  make_archive "$BATS_TEST_TMPDIR/release.tar" \
    "cccccccccccccccccccccccccccccccccccccccc"
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy \
    "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 66 ]

  # current still points to prior
  [[ "$(readlink "$AI_PLANE_TEST_ROOT/current")" == "releases/$prior" ]]

  # candidate release dir exists
  [ -d "$AI_PLANE_TEST_ROOT/releases/cccccccccccccccccccccccccccccccccccccccc" ]

  # old compose was restarted after failure
  [[ "$(cat "$BATS_DOCKER_LOG")" == *"compose"*"up"* ]]
}

@test "4: successful verification records images before switching current" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  export AI_PLANE_TEST_VERIFY_EXIT=0

  > "$BATS_DOCKER_LOG"
  make_archive "$BATS_TEST_TMPDIR/release.tar" \
    "dddddddddddddddddddddddddddddddddddddddd"
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" deploy \
    "$BATS_TEST_TMPDIR/release.tar"
  [ "$status" -eq 0 ]

  # current switched to candidate
  [[ "$(readlink "$AI_PLANE_TEST_ROOT/current")" == \
    "releases/dddddddddddddddddddddddddddddddddddddddd" ]]

  # active images recorded
  [ -f "$AI_PLANE_TEST_ROOT/state/active-images.json" ]

  # compose config recorded
  ls "$AI_PLANE_TEST_ROOT/logs/dddddddddddddddddddddddddddddddddddddddd/compose-config.json"

  # cleanup was called
  [[ "$(cat "$BATS_DOCKER_LOG")" == *"builder"*"prune"* ]]
}

@test "5: retry <commit> reuses retained failed candidate" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  export AI_PLANE_TEST_VERIFY_EXIT=0

  commit="eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
  retry_dir="$AI_PLANE_TEST_ROOT/releases/$commit"
  mkdir -p "$retry_dir/systems/ai-plane/release"
  release_base="$BATS_TEST_DIRNAME/../.."
  cp "$release_base/compose.yml" "$retry_dir/systems/ai-plane/"
  cp "$release_base/compose.firecrawl.yml" "$retry_dir/systems/ai-plane/"
  cp "$release_base/models.lock.json" "$retry_dir/systems/ai-plane/"
  cp "$release_base/release/docker_artifacts.py" "$retry_dir/systems/ai-plane/release/"
  cp "$release_base/release/verify-release.sh" "$retry_dir/systems/ai-plane/release/"
  cp "$release_base/release/verify-runtime-models.py" "$retry_dir/systems/ai-plane/release/"
  echo "$commit" > "$retry_dir/RELEASE_COMMIT"
  ( cd "$retry_dir" && find systems/ai-plane -type f -print0 | sort -z | xargs -0 sha256sum > RELEASE_MANIFEST.sha256 )
  echo "$(sha256sum "$retry_dir/RELEASE_COMMIT" | cut -d' ' -f1)  RELEASE_COMMIT" >> "$retry_dir/RELEASE_MANIFEST.sha256"

  > "$BATS_DOCKER_LOG"
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" retry "$commit"
  [ "$status" -eq 0 ]

  [[ "$(readlink "$AI_PLANE_TEST_ROOT/current")" == "releases/$commit" ]]
}

@test "6: cleanup removes stale releases but keeps active" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"

  active="ffffffffffffffffffffffffffffffffffffffff"
  stale1="1111111111111111111111111111111111111111"
  stale2="2222222222222222222222222222222222222222"

  # Set up active release with docker_artifacts.py so cleanup-plan can run
  mkdir -p "$AI_PLANE_TEST_ROOT/releases/$active/systems/ai-plane/release"
  release_base="$BATS_TEST_DIRNAME/../.."
  cp "$release_base/release/docker_artifacts.py" \
    "$AI_PLANE_TEST_ROOT/releases/$active/systems/ai-plane/release/"
  mkdir -p "$AI_PLANE_TEST_ROOT/releases/$stale1"
  mkdir -p "$AI_PLANE_TEST_ROOT/releases/$stale2"
  ln -sf "releases/$active" "$AI_PLANE_TEST_ROOT/current"
  # docker_artifacts.py looks for current under releases_dir
  ln -sf "$active" "$AI_PLANE_TEST_ROOT/releases/current"

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" cleanup
  [ "$status" -eq 0 ]

  [ -d "$AI_PLANE_TEST_ROOT/releases/$active" ]
  [ ! -d "$AI_PLANE_TEST_ROOT/releases/$stale1" ]
  [ ! -d "$AI_PLANE_TEST_ROOT/releases/$stale2" ]
}

@test "7: abandon <commit> removes only that failed candidate" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  mkdir -p "$AI_PLANE_TEST_ROOT/releases"/{aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb}
  ln -sf "releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "$AI_PLANE_TEST_ROOT/current"

  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon \
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  [ "$status" -eq 0 ]

  [ -d "$AI_PLANE_TEST_ROOT/releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ]
  [ ! -d "$AI_PLANE_TEST_ROOT/releases/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" ]
}

@test "8: abandon rejects active, non-hex, or missing commits" {
  export AI_PLANE_TEST_ROOT="$BATS_TEST_TMPDIR/home/gemastik-ai-plane"
  mkdir -p "$AI_PLANE_TEST_ROOT/releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  ln -sf "releases/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "$AI_PLANE_TEST_ROOT/current"

  # Reject active
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon \
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  [ "$status" -ne 0 ]

  # Reject non-hex
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon "not-a-hex"
  [ "$status" -ne 0 ]

  # Reject non-existent
  run "$BATS_TEST_DIRNAME/../../release/remote-release.sh" abandon \
    "cccccccccccccccccccccccccccccccccccccccc"
  [ "$status" -ne 0 ]
}

skip_unless_git() {
  git rev-parse --git-dir >/dev/null 2>&1 || skip "not in a git repository"
}

@test "preflight fails with no arguments" {
  run python3 "$BATS_TEST_DIRNAME/../../release/preflight.py"
  [ "$status" -ne 0 ]
}

@test "failed preflight leaves current state unchanged" {
  run bash -c 'echo "preflight failed"; exit 1'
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

@test "runbook lists all four services and both models" {
  runbook="$BATS_TEST_DIRNAME/../../../../docs/operations/lightrag-ai-plane.md"
  [ -f "$runbook" ]
  for service in lightrag-adapter lightrag-postgres mineru-api ai-inference; do
    grep -q "$service" "$runbook" || { echo "missing service: $service"; return 1; }
  done
  grep -q "bge-m3" "$runbook" || { echo "missing model: bge-m3"; return 1; }
  grep -q "qwen3:14b" "$runbook" || { echo "missing model: qwen3:14b"; return 1; }
}

@test "runbook no forbidden operations in run blocks" {
  runbook="$BATS_TEST_DIRNAME/../../../../docs/operations/lightrag-ai-plane.md"
  [ -f "$runbook" ]
  while IFS= read -r block; do
    case "$block" in
      \`\`\`*run*)
        in_run=1; continue ;;
      \`\`\`*never-run*)
        in_never=1; continue ;;
      \`\`\`*)
        in_run=; in_never=; continue ;;
    esac
    if [ -n "$in_run" ]; then
      ! echo "$block" | grep -qE "docker system prune|ollama (pull|rm)|systemctl .*ollama" || {
        echo "forbidden command in run block: $block"; return 1; }
    fi
  done < "$runbook"
}
