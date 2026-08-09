#!/usr/bin/env bats

setup() {
  export TAILSCALE_BOOTSTRAP_LOG="$BATS_TEST_TMPDIR/tailscale-bootstrap.log"
  export TEST_ROOT="$BATS_TEST_TMPDIR/tailscale-bootstrap"
  export SCRIPT="$BATS_TEST_DIRNAME/../tailscale-bootstrap"
  mkdir -p "$TEST_ROOT/bin"
  : > "$TAILSCALE_BOOTSTRAP_LOG"
  printf 'AI_SERVER_TAILSCALE_FQDN=ai-server.tailnet.ts.net\n' > "$TEST_ROOT/.env"
  : > "$TEST_ROOT/compose.yml"

  cat > "$TEST_ROOT/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$TAILSCALE_BOOTSTRAP_LOG"

case " $* " in
  *" exec -T ai-plane-tunnel tailscale ip -4 "*)
    [[ "${TAILSCALE_FAKE_AUTHENTICATED:-false}" == true ]]
    ;;
  *" logs --no-color --tail=100 ai-plane-tunnel "*)
    if [[ -n "${TAILSCALE_FAKE_LOGIN_URL:-}" ]]; then
      printf 'To authenticate, visit %s\n' "$TAILSCALE_FAKE_LOGIN_URL"
    fi
    ;;
esac
EOF
  cat > "$TEST_ROOT/bin/seq" <<'EOF'
#!/usr/bin/env bash
printf '1\n'
EOF
  chmod 755 "$TEST_ROOT/bin/docker" "$TEST_ROOT/bin/seq"
  export PATH="$TEST_ROOT/bin:$PATH"
}

@test "prints the interactive login URL" {
  export TAILSCALE_FAKE_AUTHENTICATED=false
  expected_login_url="https://login.""tailscale.com/a/test-login"
  export TAILSCALE_FAKE_LOGIN_URL="$expected_login_url"

  run "$SCRIPT" --compose-file "$TEST_ROOT/compose.yml" --env-file "$TEST_ROOT/.env"

  [ "$status" -eq 0 ]
  [[ "$output" == *"$expected_login_url"* ]]
  forbidden_bootstrap_pattern="TS_""AUTHKEY|ts""key-|CLOUD""FLARE|known""_hosts|identity"
  ! grep -Eqi "$forbidden_bootstrap_pattern" <<<"$output"
  ! grep -Eqi "$forbidden_bootstrap_pattern" "$TAILSCALE_BOOTSTRAP_LOG"
  grep -Fx -- "compose -f $TEST_ROOT/compose.yml --env-file $TEST_ROOT/.env up -d ai-plane-tunnel" \
    "$TAILSCALE_BOOTSTRAP_LOG"
}

@test "does not remove the state volume when already authenticated" {
  export TAILSCALE_FAKE_AUTHENTICATED=true

  run "$SCRIPT" --compose-file "$TEST_ROOT/compose.yml" --env-file "$TEST_ROOT/.env"

  [ "$status" -eq 0 ]
  [[ "$output" == *"already authenticated"* ]]
  ! grep -q 'down -v\|volume rm' "$TAILSCALE_BOOTSTRAP_LOG"
}

@test "returns a configuration error when the environment file is missing" {
  run "$SCRIPT" --compose-file "$TEST_ROOT/compose.yml" --env-file "$TEST_ROOT/missing.env"

  [ "$status" -eq 64 ]
  [[ "$output" == *"environment file"* ]]
  [ ! -s "$TAILSCALE_BOOTSTRAP_LOG" ]
}

@test "returns a configuration error when no login URL is emitted" {
  export TAILSCALE_FAKE_AUTHENTICATED=false

  run "$SCRIPT" --compose-file "$TEST_ROOT/compose.yml" --env-file "$TEST_ROOT/.env"

  [ "$status" -eq 64 ]
  [[ "$output" == *"Tailscale login URL was not emitted"* ]]
}
