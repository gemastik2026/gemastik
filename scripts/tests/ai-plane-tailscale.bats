#!/usr/bin/env bats

setup() {
  export TEST_ROOT="$BATS_TEST_TMPDIR/ai-plane-tailscale"
  export COMMAND_LOG="$TEST_ROOT/commands.log"
  export SCRIPT="$BATS_TEST_DIRNAME/../ai-plane-tailscale"
  mkdir -p "$TEST_ROOT/bin"
  : > "$COMMAND_LOG"

  cat > "$TEST_ROOT/bin/ssh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'ssh' >> "$COMMAND_LOG"
for argument in "$@"; do
  printf ' <%s>' "$argument" >> "$COMMAND_LOG"
done
printf '\n' >> "$COMMAND_LOG"
EOF
  cat > "$TEST_ROOT/bin/scp" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'scp' >> "$COMMAND_LOG"
for argument in "$@"; do
  printf ' <%s>' "$argument" >> "$COMMAND_LOG"
done
printf '\n' >> "$COMMAND_LOG"
EOF
  chmod 755 "$TEST_ROOT/bin/ssh" "$TEST_ROOT/bin/scp"
  export PATH="$TEST_ROOT/bin:$PATH"
  export AI_SERVER_SSH_CONFIG="$TEST_ROOT/operator-ssh-config"
}

@test "install synchronizes the tracked server project and starts it remotely" {
  run "$SCRIPT" install

  [ "$status" -eq 0 ]
  grep -F 'gemastik-tailscale/config' "$COMMAND_LOG"
  grep -F 'gemastik-tailscale/state' "$COMMAND_LOG"
  grep -F 'systems/platform/tailscale/server/compose.yml' "$COMMAND_LOG"
  grep -F 'ai-server:~/gemastik-tailscale/compose.yml' "$COMMAND_LOG"
  grep -F 'systems/platform/tailscale/server/config/serve.json' "$COMMAND_LOG"
  grep -F 'ai-server:~/gemastik-tailscale/config/serve.json' "$COMMAND_LOG"
  grep -F 'docker compose -f ~/gemastik-tailscale/compose.yml config -q' "$COMMAND_LOG"
  grep -F 'docker compose -f ~/gemastik-tailscale/compose.yml up -d' "$COMMAND_LOG"
  forbidden_transport_pattern="TS_""AUTHKEY|CLOUD""FLARE|known""_hosts|identity"
  ! grep -E "$forbidden_transport_pattern" "$COMMAND_LOG"
}

@test "stop does not remove Tailscale state" {
  run "$SCRIPT" stop

  [ "$status" -eq 0 ]
  grep -F 'docker compose -f ~/gemastik-tailscale/compose.yml stop' "$COMMAND_LOG"
  ! grep -F 'down -v' "$COMMAND_LOG"
}

@test "status and logs use the remote Compose project" {
  run "$SCRIPT" status

  [ "$status" -eq 0 ]
  grep -F 'docker compose -f ~/gemastik-tailscale/compose.yml ps' "$COMMAND_LOG"

  : > "$COMMAND_LOG"
  run "$SCRIPT" logs

  [ "$status" -eq 0 ]
  grep -F 'docker compose -f ~/gemastik-tailscale/compose.yml logs' "$COMMAND_LOG"
}

@test "install rejects an unsafe remote root before invoking SSH" {
  export AI_SERVER_TAILSCALE_ROOT='~/gemastik-tailscale; touch /tmp/unsafe'

  run "$SCRIPT" install

  [ "$status" -ne 0 ]
  [ ! -s "$COMMAND_LOG" ]
}
