#!/usr/bin/env bash
set -u

JIT_ROOT=/opt/gemastik-jit
JIT_PORT=/dev/virtio-ports/gemastik-jit
RESULT_PORT=/dev/virtio-ports/gemastik-result
TEST_MODE_FILE=/etc/gemastik-jit/test-mode

log() {
  printf '[gemastik-guest] %s\n' "$*" >&2
  if [ -w /dev/console ]; then
    printf '[gemastik-guest] %s\n' "$*" > /dev/console 2>/dev/null || true
  fi
}

poweroff_clean() {
  sync
  log "powering off"
  /sbin/poweroff -f
}

configure_network() {
  local iface=""
  local attempt
  for attempt in $(seq 1 50); do
    iface="$(ip -o link show 2>/dev/null | awk -F': ' '{print $2}' | grep -vx 'lo' | head -n 1)"
    if [ -n "$iface" ]; then
      break
    fi
    sleep 0.2
  done
  if [ -n "${iface:-}" ]; then
    if [ -w "/proc/sys/net/ipv6/conf/$iface/disable_ipv6" ]; then
      printf '1\n' > "/proc/sys/net/ipv6/conf/$iface/disable_ipv6" || true
    fi
    ip -6 addr flush dev "$iface" || true
    ip link set dev "$iface" up || true
    ip addr replace 10.77.0.2/24 dev "$iface" || true
    ip route replace default via 10.77.0.1 dev "$iface" || true
    log "configured interface $iface with 10.77.0.2/24 via 10.77.0.1"
  else
    log "no non-loopback network interface found"
  fi
  mkdir -p /etc
  rm -f /etc/resolv.conf
  printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\noptions timeout:2 attempts:2\n' > /etc/resolv.conf
  log "configured DNS 1.1.1.1, 8.8.8.8"
}

configure_network

TEST_MODE=0
if [ -e "$TEST_MODE_FILE" ] || grep -qw 'gemastik.test=1' /proc/cmdline 2>/dev/null; then
  TEST_MODE=1
fi

READ_JIT=1
if [ "$TEST_MODE" -eq 1 ]; then
  if ! grep -q 'read-jit' "$TEST_MODE_FILE" 2>/dev/null; then
    READ_JIT=0
  fi
fi

JIT_LINE=""
if [ "$READ_JIT" -eq 1 ]; then
  JIT_LINE="$("$JIT_ROOT/bin/read-jit-line" 300)"
  read_rc=$?
  if [ "$read_rc" -ne 0 ] || [ -z "$JIT_LINE" ]; then
    log "JIT channel empty or timed out (rc=$read_rc); runner will not start"
    JIT_LINE=""
  else
    log "received JIT configuration line (${#JIT_LINE} bytes)"
    mkdir -p /run/gemastik-jit
    printf '%s' "$JIT_LINE" | sha256sum | awk '{print $1}' > /run/gemastik-jit/jit-line.sha256
  fi
else
  log "test flag set; skipping JIT channel read"
fi

if [ "$TEST_MODE" -eq 1 ]; then
  log "test flag set; runner will not start"
  if [ -x "$JIT_ROOT/test-probe" ]; then
    "$JIT_ROOT/test-probe" || true
  fi
  poweroff_clean
  exit 0
fi

if [ -z "$JIT_LINE" ]; then
  log "no JIT configuration available; not starting runner"
  poweroff_clean
  exit 0
fi

prepare_runtime_port() {
  local port="$1"
  local attempt
  for attempt in $(seq 1 100); do
    if [ -e "$port" ]; then
      chgrp jit "$port" 2>/dev/null || true
      chmod 0660 "$port" 2>/dev/null || true
      return 0
    fi
    sleep 0.1
  done
  log "runtime port missing: $port"
  return 1
}

prepare_runtime_port "$JIT_PORT" || true
prepare_runtime_port "$RESULT_PORT" || true

log "starting GitHub Actions runner as user jit"
cd "$JIT_ROOT/runner" || {
  log "runner directory missing"
  poweroff_clean
  exit 0
}
runuser -u jit -- env -i \
  HOME=/home/jit \
  USER=jit \
  LOGNAME=jit \
  PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  LANG=C.UTF-8 \
  HTTP_PROXY=http://10.77.0.100:3128 \
  HTTPS_PROXY=http://10.77.0.100:3128 \
  http_proxy=http://10.77.0.100:3128 \
  https_proxy=http://10.77.0.100:3128 \
  NO_PROXY=localhost,127.0.0.1,::1,10.77.0.1,10.77.0.100 \
  no_proxy=localhost,127.0.0.1,::1,10.77.0.1,10.77.0.100 \
  "$JIT_ROOT/runner/run.sh" --jitconfig "$JIT_LINE" < /dev/null
runner_rc=$?
log "runner exited with code $runner_rc"
poweroff_clean
exit 0
