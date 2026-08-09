#!/usr/bin/env bats

setup() {
  export TEST_ROOT="$BATS_TEST_TMPDIR/root"
  export COMMAND_LOG="$TEST_ROOT/commands.log"
  mkdir -p "$TEST_ROOT/bin" "$TEST_ROOT/scripts" "$TEST_ROOT/evidence"
  : > "$COMMAND_LOG"

  # Stub ssh
  cat > "$TEST_ROOT/bin/ssh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$COMMAND_LOG"
case "$*" in
  *"ai-server"*"tailscale status --json"*)
    echo '{"Self":{"UserID":1,"Tags":[]}}'
    ;;
  *"ai-server"*"tailscale serve status --json"*)
    echo '{"TCP":{"19621":{"TCPForward":"127.0.0.1:9621"},"3002":{"TCPForward":"127.0.0.1:3002"},"11434":{"TCPForward":"127.0.0.1:11434"}}}'
    ;;
  *"ai-server"*"ss -ltn"*)
    echo "LISTEN 127.0.0.1:9621"
    echo "LISTEN 127.0.0.1:3002"
    ;;
  *"ai-server"*"cat /var/log/ai-plane/disk-usage-"*)
    echo "DISK_REPORT: 42M used"
    ;;
  *"ai-server"*"cat /var/log/ai-plane/service-inventory.json"*)
    echo '{"services":{"firecrawl-api":{"digest":"sha256:abc"}}}'
    ;;
  *)
    exit 0
    ;;
esac
STUB
  chmod 755 "$TEST_ROOT/bin/ssh"

# Stub docker compose
  cat > "$TEST_ROOT/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$COMMAND_LOG"
if [[ "$*" == *"compose exec -T ai-plane-tunnel nc -z 127.0.0.1 3002"* ]]; then
  exit 0
fi
if [[ "$*" == *"inspect"*"ai-plane-tunnel"* ]]; then
  if [[ -n "${UNSAFE_TUNNEL_ENV:-}" ]]; then
    echo "${UNSAFE_TUNNEL_ENV}=redacted"
  else
    echo "TS_USERSPACE=false"
  fi
  exit 0
fi
exit 0
STUB
  chmod 755 "$TEST_ROOT/bin/docker"

  # Stub curl
  cat > "$TEST_ROOT/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *"FIRECRAWL_SMOKE_FETCH_URL"*|*"example.com/fetch"*)
    if [[ "$*" == *"-o /dev/null"* ]]; then
      echo "200"
      exit 0
    fi
    echo '{"success":true,"data":{"markdown":"fetched content"}}'
    exit 0
    ;;
  *"FIRECRAWL_SMOKE_JS_URL"*|*"example.com/js"*)
    echo "{\"success\":true,\"data\":{\"markdown\":\"${FIRECRAWL_SMOKE_JS_MARKER:-JS_MARKER}\"}}"
    exit 0
    ;;
  *"127.0.0.1:3002"*)
    if [[ "$*" == *"-o /dev/null"* ]]; then
      echo "422"
      exit 0
    fi
    echo '{"success":false,"error":"Blocked"}'
    exit 0
    ;;
  *)
    if [[ "$*" == *"-o /dev/null"* ]]; then
      echo "000"
      exit 0
    fi
    echo '{}'
    exit 0
    ;;
esac
STUB
  chmod 755 "$TEST_ROOT/bin/curl"

# Stub nc
  cat > "$TEST_ROOT/bin/nc" <<'STUB'
#!/usr/bin/env bash
if [[ "$*" == *"-w 3"*"11434" && -n "${PUBLIC_OLLAMA_REACHABLE:-}" ]]; then
  exit 0
fi
if [[ "$*" == *"-w 3"*"9621" || "$*" == *"-w 3"*"3002" || "$*" == *"-w 3"*"11434" ]]; then
  exit 1
fi
exit 0
STUB
  chmod 755 "$TEST_ROOT/bin/nc"

  # Stub scripts/ai-plane-release
  mkdir -p "$TEST_ROOT/scripts"
  cat > "$TEST_ROOT/scripts/ai-plane-release" <<'STUB'
#!/usr/bin/env bash
if [[ "${1:-}" == "verify" ]]; then
  if [[ -n "${AI_PLANE_RELEASE_FAIL:-}" ]]; then
    echo "release verifier diagnostic withheld"
    exit 1
  fi
  echo "AI_PLANE_VERIFY_OK"
  exit 0
fi
exit 64
STUB
  chmod 755 "$TEST_ROOT/scripts/ai-plane-release"

  export PATH="$TEST_ROOT/bin:$PATH"
  export HOME="$TEST_ROOT"
  export AI_SERVER_SSH_CONFIG="$TEST_ROOT/ssh_config"
  export FIRECRAWL_SMOKE_FETCH_URL="https://example.com/fetch"
  export FIRECRAWL_SMOKE_JS_URL="https://example.com/js"
  export FIRECRAWL_SMOKE_JS_MARKER="JS_MARKER"
  export AI_SERVER_PUBLIC_ADDRESS="203.0.113.1"
  export AI_SERVER_TAILSCALE_FQDN="gemastik-ai-server.tailnet.ts.net"
  export EVIDENCE_DIR="$TEST_ROOT/evidence"

  # Copy the script into test root
  cp "$BATS_TEST_DIRNAME/../verify-firecrawl-migration" "$TEST_ROOT/verify-firecrawl-migration"
  chmod 755 "$TEST_ROOT/verify-firecrawl-migration"
}

run_verifier() {
  run bash -c 'cd "$1" && "$1/verify-firecrawl-migration" "$2"' verify-firecrawl-migration "$TEST_ROOT" "$EVIDENCE_DIR"
}

@test "refuses to run without FIRECRAWL_SMOKE_FETCH_URL" {
  unset FIRECRAWL_SMOKE_FETCH_URL
  run_verifier
  [ "$status" -ne 0 ]
}

@test "refuses to run without FIRECRAWL_SMOKE_JS_URL" {
  unset FIRECRAWL_SMOKE_JS_URL
  run_verifier
  [ "$status" -ne 0 ]
}

@test "refuses to run without FIRECRAWL_SMOKE_JS_MARKER" {
  unset FIRECRAWL_SMOKE_JS_MARKER
  run_verifier
  [ "$status" -ne 0 ]
}

@test "refuses to run without AI_SERVER_PUBLIC_ADDRESS" {
  unset AI_SERVER_PUBLIC_ADDRESS
  run_verifier
  [ "$status" -ne 0 ]
}

@test "refuses to run without AI_SERVER_TAILSCALE_FQDN" {
  unset AI_SERVER_TAILSCALE_FQDN
  run_verifier
  [ "$status" -ne 0 ]
}

@test "passes all verification gates with stubs" {
  run_verifier
  [ "$status" -eq 0 ]
  [[ "$output" == *"FIRECRAWL_MIGRATION_VERIFY_OK"* ]]
}

@test "reports loopback binding and rejects wide bind" {
  run_verifier
  [ "$status" -eq 0 ]
  [[ "$output" == *"LOOPBACK_BOUND 127.0.0.1:9621"* ]]
  [[ "$output" == *"LOOPBACK_BOUND"* ]]
  [[ "$output" == *"NO_WIDE_BIND"* ]]
}

@test "reports authenticated Tailscale Serve evidence through owner SSH only" {
  run_verifier
  [ "$status" -eq 0 ]
  [[ "$output" == *"TAILSCALE_NODE_AUTHENTICATED"* ]]
  [[ "$output" == *"SERVE_PORTS_EXACT"* ]]
  [[ "$output" == *"NO_FUNNEL_CONFIG"* ]]
  grep -F "tailscale status --json" "$COMMAND_LOG"
  grep -F "tailscale serve status --json" "$COMMAND_LOG"
  ! grep -F "compose exec -T ai-plane-tunnel ssh" "$COMMAND_LOG"
  ! grep -F "disk-usage" "$COMMAND_LOG"
  ! grep -F "service-inventory" "$COMMAND_LOG"
}

@test "reports tunnel reachability" {
  run_verifier
  [ "$status" -eq 0 ]
  [[ "$output" == *"TUNNEL_REACHABLE"* ]]
}

@test "reports blocklist rejection" {
  run_verifier
  [ "$status" -eq 0 ]
  [[ "$output" == *"BLOCKLIST_REJECT"* ]]
}

@test "reports direct outbound blocked" {
  run_verifier
  [ "$status" -eq 0 ]
  [[ "$output" == *"DIRECT_OUTBOUND_BLOCKED 203.0.113.1:9621"* ]]
  [[ "$output" == *"DIRECT_OUTBOUND_BLOCKED"* ]]
}

@test "fails when the tunnel container exposes sensitive transport metadata" {
  export UNSAFE_TUNNEL_ENV="TS_""AUTHKEY"
  run_verifier
  [ "$status" -ne 0 ]
  [[ "$output" == *"TUNNEL_SENSITIVE_METADATA_FOUND"* ]]
  forbidden_auth_key="TS_""AUTHKEY"
  [[ "$output" != *"${forbidden_auth_key}=redacted"* ]]
}

@test "requires firewall review when Ollama is publicly reachable" {
  export PUBLIC_OLLAMA_REACHABLE=1
  run_verifier
  [ "$status" -ne 0 ]
  [[ "$output" == *"PUBLIC_OLLAMA_BIND_REQUIRES_HOST_FIREWALL_REVIEW"* ]]
}

@test "does not echo failed release verification diagnostics" {
  export AI_PLANE_RELEASE_FAIL=1
  run_verifier
  [ "$status" -ne 0 ]
  [[ "$output" == *"AI_PLANE_VERIFY_FAIL"* ]]
  [[ "$output" != *"release verifier diagnostic withheld"* ]]
}
