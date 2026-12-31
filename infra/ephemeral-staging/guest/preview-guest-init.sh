#!/usr/bin/env bash
set -u

PREVIEW_ROOT=/opt/gemastik-preview
RUNTIME_ROOT=/run/gemastik-preview
BOOTSTRAP_FILE="$RUNTIME_ROOT/bootstrap.json"
READY_MARKER="$RUNTIME_ROOT/guest-ready"

log() {
  printf '[gemastik-preview] %s\n' "$*" >&2
  if [ -w /dev/console ]; then
    printf '[gemastik-preview] %s\n' "$*" > /dev/console 2>/dev/null || true
  fi
}

poweroff_clean() {
  sync
  /sbin/poweroff -f
}

configure_isolated_network() {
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
    ip -6 addr flush dev "$iface" || true
    ip link set dev "$iface" up || true
    ip addr replace 10.200.0.2/24 dev "$iface" || true
    log "configured isolated interface $iface dengan 10.200.0.2/24 tanpa default gateway"
  else
    log "no non-loopback interface found"
  fi
  rm -f /etc/resolv.conf
  printf 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n' > /etc/resolv.conf
}

prepare_channels() {
  for port in preview-platform-http preview-ppid-http; do
    local target="/dev/virtio-ports/$port"
    local attempt
    for attempt in $(seq 1 100); do
      if [ -e "$target" ]; then
        chmod 0660 "$target" 2>/dev/null || true
        break
      fi
      sleep 0.1
    done
    if [ ! -e "$target" ]; then
      log "private preview channel missing: $port"
      return 1
    fi
  done
  return 0
}

mkdir -p "$RUNTIME_ROOT"
chmod 0700 "$RUNTIME_ROOT"
configure_isolated_network
prepare_channels || true

if [ ! -e /dev/virtio-ports/preview-platform-http ] || [ ! -e /dev/virtio-ports/preview-ppid-http ]; then
  log "private HTTP channels unavailable"
  poweroff_clean
  exit 0
fi

/opt/node22.24.0/bin/node --experimental-strip-types "$PREVIEW_ROOT/bin/preview-http-relay.ts"   --platform /dev/virtio-ports/preview-platform-http   --ppid /dev/virtio-ports/preview-ppid-http &
RELAY_PID=$!

if [ -e "$PREVIEW_ROOT/test-probe" ]; then
  "$PREVIEW_ROOT/test-probe" || true
  poweroff_clean
  exit 0
fi

for attempt in $(seq 1 600); do
  if [ -s "$BOOTSTRAP_FILE" ]; then
    break
  fi
  sleep 0.5
done
if [ ! -s "$BOOTSTRAP_FILE" ]; then
  log "bootstrap preview tidak diterima; mematikan guest"
  poweroff_clean
  exit 0
fi

if /opt/node22.24.0/bin/node --experimental-strip-types "$PREVIEW_ROOT/bin/preview-controller.ts" --bootstrap "$BOOTSTRAP_FILE"; then
  date -u +%Y-%m-%dT%H:%M:%SZ > "$READY_MARKER"
  log "preview siap"
  while kill -0 "$RELAY_PID" 2>/dev/null; do
    sleep 30
  done
  log "HTTP relay berhenti"
  poweroff_clean
else
  log "bootstrap preview gagal"
  kill "$RELAY_PID" 2>/dev/null || true
  poweroff_clean
fi
