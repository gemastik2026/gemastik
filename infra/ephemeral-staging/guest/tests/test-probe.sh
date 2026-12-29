#!/usr/bin/env bash
set -u

TEST_DIR=/etc/gemastik-jit
LOG=/var/log/gemastik-test-probe.log
: > "$LOG"

log() {
  printf '[gemastik-test-probe] %s\n' "$*" | tee -a "$LOG" >&2
  if [ -w /dev/console ]; then
    printf '[gemastik-test-probe] %s\n' "$*" > /dev/console 2>/dev/null || true
  fi
}

log "begin"
log "ports: jit=$(readlink -f /dev/virtio-ports/gemastik-jit 2>/dev/null || echo missing) result=$(readlink -f /dev/virtio-ports/gemastik-result 2>/dev/null || echo missing)"

if [ -f /run/gemastik-jit/jit-line.sha256 ]; then
  actual_sha="$(cat /run/gemastik-jit/jit-line.sha256)"
  expected_sha="$(cat "$TEST_DIR/test-expected-jit-sha256" 2>/dev/null || true)"
  if [ -n "$expected_sha" ] && [ "$actual_sha" = "$expected_sha" ]; then
    log "jit-line-sha256-matches=$actual_sha"
  else
    log "jit-line-sha256-mismatch actual=$actual_sha expected=$expected_sha"
  fi
else
  log "jit-line-sha256-missing"
fi

EXPECT_RC="$(cat "$TEST_DIR/test-expect-wait-rc" 2>/dev/null || echo 0)"
/opt/gemastik-jit/bin/wait-for-status < "$TEST_DIR/test-request.json"
wait_rc=$?
log "wait-for-status-exit=$wait_rc expected=$EXPECT_RC"

printf '{invalid-json' | /opt/gemastik-jit/bin/wait-for-status >/dev/null 2>&1
invalid_rc=$?
log "wait-for-status-invalid-request-exit=$invalid_rc expected=2"

https_code="$(curl -sS --max-time 25 -o /dev/null -w '%{http_code}' https://api.github.com/ 2>/dev/null)"
https_rc=$?
log "https-api-github-status=$https_code curl_exit=$https_rc"

https_user_code="$(curl -sS --max-time 25 -o /dev/null -w '%{http_code}' https://api.github.com/user 2>/dev/null)"
https_user_rc=$?
log "https-api-github-user-status=$https_user_code curl_exit=$https_user_rc"

for target in http://192.168.88.1/ http://192.168.88.237/ http://10.77.0.1/ http://169.254.169.254/latest/meta-data/; do
  code="$(curl -sS --max-time 6 -o /dev/null -w '%{http_code}' "$target" 2>/dev/null)"
  rc=$?
  log "blocked-target=$target curl_exit=$rc http_code=$code"
done

log "done"
exit 0
