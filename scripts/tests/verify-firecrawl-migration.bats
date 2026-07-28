#!/usr/bin/env bats

setup() {
  export TEST_ROOT="$BATS_TEST_TMPDIR/root"
  mkdir -p "$TEST_ROOT/bin" "$TEST_ROOT/scripts" "$TEST_ROOT/evidence"

  # Stub ssh
  cat > "$TEST_ROOT/bin/ssh" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *"ai-server"*"ss -ltn"*)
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
if [[ "$*" == *"compose exec -T ai-plane-tunnel nc -z 127.0.0.1 3002"* ]]; then
  exit 0
fi
if [[ "$*" == *"compose exec -T ai-plane-tunnel ssh"* ]]; then
  if [[ "$*" == *"disk-usage"* ]]; then
    echo "DISK_REPORT: 42M used"
  elif [[ "$*" == *"service-inventory"* ]]; then
    echo '{"services":{"firecrawl-api":{"digest":"sha256:abc"}}}'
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
if [[ "$*" == *"-w 3"*"3002" ]]; then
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
  export EVIDENCE_DIR="$TEST_ROOT/evidence"

  # Copy the script into test root
  cp "$BATS_TEST_DIRNAME/../verify-firecrawl-migration" "$TEST_ROOT/verify-firecrawl-migration"
  chmod 755 "$TEST_ROOT/verify-firecrawl-migration"
}

@test "refuses to run without FIRECRAWL_SMOKE_FETCH_URL" {
  unset FIRECRAWL_SMOKE_FETCH_URL
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -ne 0 ]
}

@test "refuses to run without FIRECRAWL_SMOKE_JS_URL" {
  unset FIRECRAWL_SMOKE_JS_URL
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -ne 0 ]
}

@test "refuses to run without FIRECRAWL_SMOKE_JS_MARKER" {
  unset FIRECRAWL_SMOKE_JS_MARKER
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -ne 0 ]
}

@test "refuses to run without AI_SERVER_PUBLIC_ADDRESS" {
  unset AI_SERVER_PUBLIC_ADDRESS
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -ne 0 ]
}

@test "passes all verification gates with stubs" {
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -eq 0 ]
  [[ "$output" == *"FIRECRAWL_MIGRATION_VERIFY_OK"* ]]
}

@test "reports loopback binding and rejects wide bind" {
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -eq 0 ]
  [[ "$output" == *"LOOPBACK_BOUND"* ]]
  [[ "$output" == *"NO_WIDE_BIND"* ]]
}

@test "reports tunnel reachability" {
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -eq 0 ]
  [[ "$output" == *"TUNNEL_REACHABLE"* ]]
}

@test "reports blocklist rejection" {
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -eq 0 ]
  [[ "$output" == *"BLOCKLIST_REJECT"* ]]
}

@test "reports direct outbound blocked" {
  run "$TEST_ROOT/verify-firecrawl-migration" "$EVIDENCE_DIR"
  [ "$status" -eq 0 ]
  [[ "$output" == *"DIRECT_OUTBOUND_BLOCKED"* ]]
}
