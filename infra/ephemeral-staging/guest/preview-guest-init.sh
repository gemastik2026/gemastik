#!/usr/bin/env bash
set -u

PREVIEW_ROOT=/opt/gemastik-preview
RUNTIME_ROOT=/run/gemastik-preview
SEED_DIR="$RUNTIME_ROOT/seed"
BOOTSTRAP_FILE="$RUNTIME_ROOT/bootstrap.json"
READY_MARKER="$RUNTIME_ROOT/guest-ready"
SEED_DEVICE=/dev/disk/by-id/virtio-gemastik-seed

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
    ip addr replace 10.0.2.15/24 dev "$iface" || true
    ip route del default 2>/dev/null || true
    log "configured isolated build interface $iface via allowlist proxy"
  else
    log "no non-loopback interface found"
  fi
  rm -f /etc/resolv.conf
  printf 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n' > /etc/resolv.conf
  sysctl -w net.ipv4.ip_forward=1 2>/dev/null || true

  local proxy_url="http://10.0.2.100:3128"
  local no_proxy="localhost,127.0.0.1,::1,10.0.2.100,172.17.0.1,host.docker.internal"
  export HTTP_PROXY="$proxy_url" HTTPS_PROXY="$proxy_url" http_proxy="$proxy_url" https_proxy="$proxy_url" NO_PROXY="$no_proxy" no_proxy="$no_proxy"
  install -d -m 0755 /etc/systemd/system/docker.service.d /etc/apt/apt.conf.d /etc/gemastik-preview
  export DOCKER_CONFIG="$RUNTIME_ROOT/docker-config"
  install -d -m 0700 "$DOCKER_CONFIG"
  printf '{"proxies":{"default":{"httpProxy":"%s","httpsProxy":"%s","noProxy":"%s"}}}\n' \
    "$proxy_url" "$proxy_url" "$no_proxy" > "$DOCKER_CONFIG/config.json"
  cat > /etc/systemd/system/docker.service.d/http-proxy.conf <<EOF
[Service]
Environment="HTTP_PROXY=$proxy_url" "HTTPS_PROXY=$proxy_url" "http_proxy=$proxy_url" "https_proxy=$proxy_url" "NO_PROXY=$no_proxy" "no_proxy=$no_proxy"
EOF
  cat > /etc/apt/apt.conf.d/99gemastik-preview-proxy <<EOF
Acquire::http::Proxy "$proxy_url";
Acquire::https::Proxy "$proxy_url";
EOF
  cat > /etc/gemastik-preview/build-proxy.env <<EOF
HTTP_PROXY=$proxy_url
HTTPS_PROXY=$proxy_url
http_proxy=$proxy_url
https_proxy=$proxy_url
NO_PROXY=$no_proxy
no_proxy=$no_proxy
EOF
  systemctl daemon-reload || true
  for _ in $(seq 1 50); do
    if systemctl is-active --quiet docker; then break; fi
    sleep 0.2
  done
}

prepare_channels() {
  for port in preview-platform-http preview-ppid-http preview-ai-http preview-build-control; do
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

read_fw_cfg_digest() {
  local name="$1"
  local path="/sys/firmware/qemu_fw_cfg/by_name/opt/gemastik/$name/raw"
  local attempt
  modprobe qemu_fw_cfg 2>/dev/null || true
  for attempt in $(seq 1 50); do
    if [ -r "$path" ]; then
      tr -d ' \r\n' < "$path"
      return 0
    fi
    sleep 0.1
  done
  return 1
}

mount_seed_disk() {
  local attempt
  for attempt in $(seq 1 100); do
    if [ -b "$SEED_DEVICE" ]; then
      break
    fi
    sleep 0.1
  done
  if [ ! -b "$SEED_DEVICE" ]; then
    log "seed preview disk missing"
    return 1
  fi
  mkdir -p "$SEED_DIR"
  if ! mount -t ext4 -o ro,noload,nodev,nosuid,noexec "$SEED_DEVICE" "$SEED_DIR"; then
    log "seed preview mount failed"
    return 1
  fi
}

run_dependency_builder() {
  local output_device=/dev/disk/by-id/virtio-gemastik-export
  if [ ! -e "$output_device" ]; then
    log "dependency builder export device missing"
    return 1
  fi
  if /opt/node22.24.0/bin/node --experimental-strip-types "$PREVIEW_ROOT/bin/preview-dependency-builder.ts" \
    --seed "$SEED_DIR" \
    --output-device "$output_device" \
    --root /var/lib/gemastik-preview/dependency-build; then
    return 0
  fi
  return 1
}

apply_seed_disk() {
  local manifest_digest
  if ! manifest_digest="$(read_fw_cfg_digest preview-manifest-sha256)"; then
    log "manifest digest fw_cfg missing"
    umount "$SEED_DIR" || true
    return 1
  fi
  if ! /opt/node22.24.0/bin/node --experimental-strip-types "$PREVIEW_ROOT/bin/preview-seed.ts" \
    --seed "$SEED_DIR" \
    --manifest-sha256 "$manifest_digest" \
    --source "$PREVIEW_ROOT/source" \
    --runtime "$RUNTIME_ROOT" \
    --wrapper "$PREVIEW_ROOT/compose.preview.yml" \
    --override "$PREVIEW_ROOT/compose.preview.override.yml"; then
    log "seed preview apply failed"
    umount "$SEED_DIR" || true
    return 1
  fi
  umount "$SEED_DIR" || true
  rmdir "$SEED_DIR" 2>/dev/null || true
  local slot
  slot="$(grep '^AI_PLANE_INDEX_SLOT=' "$RUNTIME_ROOT/preview.env" | head -n 1 | cut -d= -f2- | tr -d '"')"
  if [ -z "$slot" ]; then
    log "AI_PLANE_INDEX_SLOT missing"
    return 1
  fi
  mkdir -p "$PREVIEW_ROOT/ai-plane/data/index-slots/$slot/postgres" \
    "$PREVIEW_ROOT/ai-plane/data/index-slots/$slot/lightrag" \
    "$PREVIEW_ROOT/ai-plane/data/firecrawl-postgres" \
    "$PREVIEW_ROOT/ai-plane/data/mineru-api"
  chown -R 1000:1000 "$PREVIEW_ROOT/ai-plane" 2>/dev/null || true
  chown 999:999 "$PREVIEW_ROOT/ai-plane/data/index-slots/$slot/postgres"
  chmod 700 "$PREVIEW_ROOT/ai-plane/data/index-slots/$slot/postgres"
  return 0
}

mkdir -p "$RUNTIME_ROOT"
chmod 0700 "$RUNTIME_ROOT"
configure_isolated_network

if [ -e "$PREVIEW_ROOT/test-probe" ]; then
  "$PREVIEW_ROOT/test-probe" || true
  poweroff_clean
  exit 0
fi

if ! mount_seed_disk; then
  poweroff_clean
  exit 0
fi

if [ -f "$SEED_DIR/request.json" ]; then
  if run_dependency_builder; then
    log "builder dependensi selesai"
  else
    log "builder dependensi gagal"
  fi
  umount "$SEED_DIR" || true
  sync
  poweroff_clean
  exit 0
fi

if ! apply_seed_disk; then
  umount "$SEED_DIR" || true
  poweroff_clean
  exit 0
fi

prepare_channels || true
if [ ! -e /dev/virtio-ports/preview-platform-http ] || [ ! -e /dev/virtio-ports/preview-ppid-http ] || [ ! -e /dev/virtio-ports/preview-ai-http ] || [ ! -e /dev/virtio-ports/preview-build-control ]; then
  log "private HTTP channels unavailable"
  poweroff_clean
  exit 0
fi

/opt/node22.24.0/bin/node --experimental-strip-types "$PREVIEW_ROOT/bin/preview-http-relay.ts" \
  --platform /dev/virtio-ports/preview-platform-http \
  --ppid /dev/virtio-ports/preview-ppid-http &
RELAY_PID=$!
/opt/node22.24.0/bin/node --experimental-strip-types "$PREVIEW_ROOT/bin/preview-ai-relay.ts" \
  --channel /dev/virtio-ports/preview-ai-http &
AI_RELAY_PID=$!

if [ ! -s "$BOOTSTRAP_FILE" ]; then
  log "bootstrap preview tidak tersedia setelah seed"
  kill "$RELAY_PID" "$AI_RELAY_PID" 2>/dev/null || true
  sync
  sleep 2
  poweroff_clean
  exit 0
fi

if /opt/node22.24.0/bin/node --experimental-strip-types "$PREVIEW_ROOT/bin/preview-controller.ts" --bootstrap "$BOOTSTRAP_FILE"; then
  date -u +%Y-%m-%dT%H:%M:%SZ > "$READY_MARKER"
  log "preview siap"
  while kill -0 "$RELAY_PID" 2>/dev/null && kill -0 "$AI_RELAY_PID" 2>/dev/null; do
    sleep 30
  done
  log "HTTP relay berhenti"
  poweroff_clean
else
  log "bootstrap preview gagal"
  kill "$RELAY_PID" "$AI_RELAY_PID" 2>/dev/null || true
  poweroff_clean
fi
