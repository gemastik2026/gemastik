#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK_DIR="${WORK_DIR:-/var/tmp/gemastik-preview-build}"
OUTPUT_DIR="${OUTPUT_DIR:-/var/lib/gemastik-ephemeral/images}"
BASE_URL="https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img"
BASE_SUMS_URL="https://cloud-images.ubuntu.com/noble/current/SHA256SUMS"
NODE_VERSION="22.24.0"
NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"
NODE_SUMS_URL="https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"

MNT="$WORK_DIR/mnt"
BASE_IMG="$WORK_DIR/noble-server-cloudimg-amd64.img"
BASE_SUMS="$WORK_DIR/SHA256SUMS"
NODE_TAR="$WORK_DIR/node-v${NODE_VERSION}-linux-x64.tar.xz"
NODE_SUMS="$WORK_DIR/SHASUMS256.txt"
BUILD_IMG="$WORK_DIR/preview-build.qcow2"
NBD_DEV="${NBD_DEV:-/dev/nbd0}"

NBD_CONNECTED=0
MOUNTED=0
BIND_MOUNTS=()

unmount_sys_tree() {
  local root="$1"
  if mountpoint -q "$root/sys/firmware/efi/efivars"; then
    umount "$root/sys/firmware/efi/efivars" 2>/dev/null || umount -l "$root/sys/firmware/efi/efivars" 2>/dev/null || true
  fi
  if mountpoint -q "$root/sys"; then
    umount "$root/sys" 2>/dev/null || umount -l "$root/sys" 2>/dev/null || true
  fi
}

cleanup() {
  set +e
  unmount_sys_tree "$MNT"
  for ((i=${#BIND_MOUNTS[@]}-1; i>=0; i--)); do
    if mountpoint -q "${BIND_MOUNTS[$i]}"; then
      umount "${BIND_MOUNTS[$i]}" 2>/dev/null
    fi
  done
  if [ "$MOUNTED" -eq 1 ]; then
    umount "$MNT/boot" 2>/dev/null
    umount "$MNT" 2>/dev/null
  fi
  if [ "$NBD_CONNECTED" -eq 1 ]; then
    qemu-nbd --disconnect "$NBD_DEV" >/dev/null 2>&1
  fi
}
trap cleanup EXIT

for required in curl python3 qemu-img qemu-nbd tar xz sha256sum chroot mount umount; do
  command -v "$required" >/dev/null || {
    echo "missing required command: $required" >&2
    exit 1
  }
done

mkdir -p "$WORK_DIR" "$OUTPUT_DIR"
cd "$WORK_DIR"

echo "== download/verify Ubuntu 24.04 cloud image =="
curl -fsSL "$BASE_SUMS_URL" -o "$BASE_SUMS"
if [ ! -s "$BASE_IMG" ]; then
  curl -fsSL "$BASE_URL" -o "$BASE_IMG"
fi
EXPECTED_BASE_SHA="$(awk '$2 == "*noble-server-cloudimg-amd64.img" || $2 == "noble-server-cloudimg-amd64.img" {print $1; exit}' "$BASE_SUMS")"
test -n "$EXPECTED_BASE_SHA"
ACTUAL_BASE_SHA="$(sha256sum "$BASE_IMG" | awk '{print $1}')"
if [ "$ACTUAL_BASE_SHA" != "$EXPECTED_BASE_SHA" ]; then
  echo "base image sha256 mismatch" >&2
  exit 1
fi

echo "== download/verify Node 22 for guest controller =="
curl -fsSL "$NODE_SUMS_URL" -o "$NODE_SUMS"
if [ ! -s "$NODE_TAR" ]; then
  curl -fsSL "$NODE_URL" -o "$NODE_TAR"
fi
EXPECTED_NODE_SHA="$(awk '$2 == "node-v'"$NODE_VERSION"'-linux-x64.tar.xz" {print $1; exit}' "$NODE_SUMS")"
test -n "$EXPECTED_NODE_SHA"
ACTUAL_NODE_SHA="$(sha256sum "$NODE_TAR" | awk '{print $1}')"
if [ "$ACTUAL_NODE_SHA" != "$EXPECTED_NODE_SHA" ]; then
  echo "node archive sha256 mismatch" >&2
  exit 1
fi

echo "== prepare qcow2 image =="
rm -f "$BUILD_IMG"
cp --sparse=always "$BASE_IMG" "$BUILD_IMG"
qemu-img resize "$BUILD_IMG" 60G
modprobe nbd max_part=8
qemu-nbd --disconnect "$NBD_DEV" >/dev/null 2>&1 || true
qemu-nbd --connect="$NBD_DEV" "$BUILD_IMG"
NBD_CONNECTED=1
sleep 1
growpart "$NBD_DEV" 1
e2fsck -fy "${NBD_DEV}p1" || true
resize2fs "${NBD_DEV}p1"
mkdir -p "$MNT"
mount "${NBD_DEV}p1" "$MNT"
mkdir -p "$MNT/boot"
mount "${NBD_DEV}p16" "$MNT/boot"
MOUNTED=1

echo "== bind mounts =="
mkdir -p "$MNT/dev/pts" "$MNT/proc" "$MNT/sys" "$MNT/run"
mount --bind /dev "$MNT/dev"
BIND_MOUNTS+=("$MNT/dev")
mount --bind /dev/pts "$MNT/dev/pts"
BIND_MOUNTS+=("$MNT/dev/pts")
mount -t proc proc "$MNT/proc"
BIND_MOUNTS+=("$MNT/proc")
mount -t sysfs sysfs "$MNT/sys"
BIND_MOUNTS+=("$MNT/sys")

echo "== install preview guest runtime =="
install -d -o root -g root -m 0755 "$MNT/opt/gemastik-preview" "$MNT/opt/gemastik-preview/bin" "$MNT/opt/gemastik-preview/source" "$MNT/etc/gemastik-preview"
install -d -o root -g root -m 0755 "$MNT/opt/gemastik-preview/bin/scripts/ci" "$MNT/opt/gemastik-preview/bin/scripts/ephemeral-staging"
install -o root -g root -m 0755 "$SCRIPT_DIR/preview-guest-init.sh" "$MNT/opt/gemastik-preview/bin/preview-init.sh"
install -o root -g root -m 0644 "$SCRIPT_DIR/preview-bootstrap.ts" "$MNT/opt/gemastik-preview/bin/preview-bootstrap.ts"
install -o root -g root -m 0644 "$SCRIPT_DIR/preview-controller.ts" "$MNT/opt/gemastik-preview/bin/preview-controller.ts"
install -o root -g root -m 0644 "$SCRIPT_DIR/preview-dependency-builder.ts" "$MNT/opt/gemastik-preview/bin/preview-dependency-builder.ts"
install -o root -g root -m 0644 "$SCRIPT_DIR/preview-cache-format.ts" "$MNT/opt/gemastik-preview/bin/preview-cache-format.ts"
install -o root -g root -m 0644 "$SCRIPT_DIR/preview-seed.ts" "$MNT/opt/gemastik-preview/bin/preview-seed.ts"
install -o root -g root -m 0644 "$SCRIPT_DIR/compose.preview.yml" "$MNT/opt/gemastik-preview/compose.preview.yml"
install -o root -g root -m 0644 "$SCRIPT_DIR/compose.preview.override.yml" "$MNT/opt/gemastik-preview/compose.preview.override.yml"
install -o root -g root -m 0644 "$SCRIPT_DIR/preview-http-relay.ts" "$MNT/opt/gemastik-preview/bin/preview-http-relay.ts"
install -o root -g root -m 0644 "$SCRIPT_DIR/preview-ai-relay.ts" "$MNT/opt/gemastik-preview/bin/preview-ai-relay.ts"
install -o root -g root -m 0644 "$SCRIPT_DIR/gemastik-preview-guest.service" "$MNT/etc/systemd/system/gemastik-preview-guest.service"
ln -sf /etc/systemd/system/gemastik-preview-guest.service "$MNT/etc/systemd/system/multi-user.target.wants/gemastik-preview-guest.service"

REPO_ROOT_FALLBACK="$(cd "$SCRIPT_DIR/../../.." && pwd)"
for controller_file in \
  scripts/ci/build-image.ts \
  scripts/ci/build-cache-inputs.ts \
  scripts/ephemeral-staging/cache.ts \
  scripts/ephemeral-staging/oci-build-cache.ts \
  scripts/ephemeral-staging/util.ts; do
  source_file="$SCRIPT_DIR/vendor/$controller_file"
  if [ ! -f "$source_file" ]; then
    source_file="$REPO_ROOT_FALLBACK/$controller_file"
  fi
  test -f "$source_file"
  install -o root -g root -m 0644 "$source_file" "$MNT/opt/gemastik-preview/bin/$controller_file"
done

install -d -o root -g root -m 0755 "$MNT/opt/node22.24.0"
tar -xJf "$NODE_TAR" -C "$MNT/opt/node22.24.0" --strip-components=1 --no-same-owner
test -x "$MNT/opt/node22.24.0/bin/node"
test -x "$MNT/opt/node22.24.0/bin/npm"

install -d -o root -g root -m 0755 "$MNT/etc/udev/rules.d"
printf '%s\n' \
  'SUBSYSTEM=="virtio-ports", KERNEL=="vport*", ATTR{name}=="preview-platform-http", GROUP="root", MODE="0660"' \
  'SUBSYSTEM=="virtio-ports", KERNEL=="vport*", ATTR{name}=="preview-ppid-http", GROUP="root", MODE="0660"' \
  'SUBSYSTEM=="virtio-ports", KERNEL=="vport*", ATTR{name}=="preview-ai-http", GROUP="root", MODE="0660"' \
  'SUBSYSTEM=="virtio-ports", KERNEL=="vport*", ATTR{name}=="preview-build-control", GROUP="root", MODE="0660"' \
  > "$MNT/etc/udev/rules.d/71-gemastik-preview-ports.rules"

echo "== install docker engine in guest =="
rm -f "$MNT/etc/resolv.conf"
printf 'nameserver 10.0.2.3\noptions timeout:2 attempts:2\n' > "$MNT/etc/resolv.conf"
install -d -o root -g root -m 0755 "$MNT/etc/docker"
printf '{}\n' > "$MNT/etc/docker/daemon.json"
KERNEL_VERSION="$(basename "$(ls -d "$MNT"/usr/lib/modules/* 2>/dev/null | head -n1)")"
test -n "$KERNEL_VERSION"
chroot "$MNT" env DEBIAN_FRONTEND=noninteractive apt-get update
chroot "$MNT" env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl docker.io docker-compose-v2 docker-buildx jq "linux-modules-extra-${KERNEL_VERSION}"
test -n "$(find "$MNT/usr/lib/modules/$KERNEL_VERSION" -name 'qemu_fw_cfg.ko*' -print -quit)"
install -d -o root -g root -m 0755 "$MNT/etc/systemd/system/docker.service.d" "$MNT/etc/apt/apt.conf.d"
cat > "$MNT/etc/systemd/system/docker.service.d/http-proxy.conf" <<'EOF'
[Service]
Environment="HTTP_PROXY=http://10.0.2.100:3128" "HTTPS_PROXY=http://10.0.2.100:3128" "http_proxy=http://10.0.2.100:3128" "https_proxy=http://10.0.2.100:3128" "NO_PROXY=localhost,127.0.0.1,::1,10.0.2.100,172.17.0.1,host.docker.internal" "no_proxy=localhost,127.0.0.1,::1,10.0.2.100,172.17.0.1,host.docker.internal"
EOF
cat > "$MNT/etc/apt/apt.conf.d/99gemastik-preview-proxy" <<'EOF'
Acquire::http::Proxy "http://10.0.2.100:3128";
Acquire::https::Proxy "http://10.0.2.100:3128";
EOF
chroot "$MNT" systemctl enable docker.service
chroot "$MNT" systemctl disable systemd-networkd.service systemd-resolved.service ssh.service ssh.socket || true

touch "$MNT/etc/cloud/cloud-init.disabled"
printf 'gemastik-pr-preview\n' > "$MNT/etc/hostname"
for unit in \
  cloud-init-local.service cloud-init.service cloud-config.service cloud-final.service \
  systemd-networkd.service systemd-networkd.socket systemd-networkd-wait-online.service \
  systemd-resolved.service systemd-timesyncd.service \
  ssh.service ssh.socket ssh@.service \
  snapd.service snapd.socket snapd.seeded.service snapd.apparmor.service snapd.autoimport.service \
  unattended-upgrades.service apt-daily.service apt-daily-upgrade.service \
  pollinate.service ModemManager.service open-vm-tools.service ufw.service \
  networkd-dispatcher.service apport.service lxd-installer.socket \
  serial-getty@ttyS0.service; do
  ln -sf /dev/null "$MNT/etc/systemd/system/$unit"
done
mkdir -p "$MNT/etc/ssh/sshd_config.d"
printf 'PermitRootLogin no\nPasswordAuthentication no\n' > "$MNT/etc/ssh/sshd_config.d/99-gemastik-preview.conf"
: > "$MNT/etc/machine-id"
rm -f "$MNT/var/cache/apt/archives/"*.deb

echo "== verify guest files =="
test -x "$MNT/opt/gemastik-preview/bin/preview-init.sh"
test -f "$MNT/opt/gemastik-preview/bin/preview-seed.ts"
test -f "$MNT/opt/gemastik-preview/compose.preview.yml"
test -f "$MNT/opt/gemastik-preview/compose.preview.override.yml"
test -f "$MNT/opt/gemastik-preview/bin/preview-controller.ts"
test -f "$MNT/opt/gemastik-preview/bin/preview-dependency-builder.ts"
test -f "$MNT/opt/gemastik-preview/bin/preview-cache-format.ts"
test -f "$MNT/opt/gemastik-preview/bin/preview-bootstrap.ts"
test -f "$MNT/opt/gemastik-preview/bin/preview-http-relay.ts"
test -f "$MNT/opt/gemastik-preview/bin/preview-ai-relay.ts"
test -f "$MNT/opt/gemastik-preview/bin/scripts/ci/build-image.ts"
test -f "$MNT/opt/gemastik-preview/bin/scripts/ci/build-cache-inputs.ts"
test -f "$MNT/opt/gemastik-preview/bin/scripts/ephemeral-staging/cache.ts"
test -f "$MNT/opt/gemastik-preview/bin/scripts/ephemeral-staging/oci-build-cache.ts"
test -f "$MNT/opt/gemastik-preview/bin/scripts/ephemeral-staging/util.ts"
test -L "$MNT/etc/systemd/system/multi-user.target.wants/gemastik-preview-guest.service"
test -e "$MNT/etc/cloud/cloud-init.disabled"
test -f "$MNT/etc/udev/rules.d/71-gemastik-preview-ports.rules"
test -f "$MNT/etc/systemd/system/docker.service.d/http-proxy.conf"
test -f "$MNT/etc/apt/apt.conf.d/99gemastik-preview-proxy"
test -x "$MNT/opt/node22.24.0/bin/node"
test -f "$MNT/usr/bin/docker"
KERNEL_VERSION="$(basename "$(ls -d "$MNT"/usr/lib/modules/* 2>/dev/null | head -n1)")"
test -n "$KERNEL_VERSION"

echo "== finalize immutable image =="
unmount_sys_tree "$MNT"
for ((i=${#BIND_MOUNTS[@]}-1; i>=0; i--)); do
  if mountpoint -q "${BIND_MOUNTS[$i]}"; then
    umount "${BIND_MOUNTS[$i]}"
  fi
done
BIND_MOUNTS=()
umount "$MNT/boot"
umount "$MNT"
MOUNTED=0
qemu-nbd --disconnect "$NBD_DEV" >/dev/null
NBD_CONNECTED=0
FINAL_IMG="$OUTPUT_DIR/preview-guest.qcow2"
rm -f "$FINAL_IMG"
cp --sparse=always "$BUILD_IMG" "$FINAL_IMG"
chown root:root "$FINAL_IMG"
chmod 0444 "$FINAL_IMG"
qemu-img check "$FINAL_IMG" >/dev/null
IMAGE_SHA="$(sha256sum "$FINAL_IMG" | awk '{print $1}')"
IMAGE_SIZE="$(stat -c %s "$FINAL_IMG")"
QEMU_SYSTEM_PATH="${QEMU_SYSTEM_PATH:-/usr/bin/qemu-system-x86_64}"
QEMU_SYSTEM_SHA="${QEMU_SYSTEM_SHA:-0000000000000000000000000000000000000000000000000000000000000000}"
QEMU_IMG_PATH="${QEMU_IMG_PATH:-/usr/bin/qemu-img}"
QEMU_IMG_SHA="${QEMU_IMG_SHA:-0000000000000000000000000000000000000000000000000000000000000000}"

python3 - "$OUTPUT_DIR/preview-manifest.json" "$SCRIPT_DIR" <<PY
import hashlib, json, os, sys, datetime
out = sys.argv[1]
script_dir = sys.argv[2]
def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()
manifest = {
    "schemaVersion": 1,
    "kind": "pr-preview-guest",
    "builtAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "guestImage": {
        "path": "${FINAL_IMG}",
        "sha256": "${IMAGE_SHA}",
        "sizeBytes": int("${IMAGE_SIZE}"),
        "mode": "0444",
        "owner": "root:root",
    },
    "baseImage": {"url": "${BASE_URL}", "sha256": "${ACTUAL_BASE_SHA}"},
    "node": {
        "version": "v${NODE_VERSION}",
        "executable": "/opt/node22.24.0/bin/node",
        "archiveSha256": "${ACTUAL_NODE_SHA}",
    },
    "guestScripts": {
        "previewInit": {"path": "/opt/gemastik-preview/bin/preview-init.sh", "sha256": sha(os.path.join(script_dir, "preview-guest-init.sh"))},
        "previewSeed": {"path": "/opt/gemastik-preview/bin/preview-seed.ts", "sha256": sha(os.path.join(script_dir, "preview-seed.ts"))},
        "previewCompose": {"path": "/opt/gemastik-preview/compose.preview.yml", "sha256": sha(os.path.join(script_dir, "compose.preview.yml"))},
        "previewComposeOverride": {"path": "/opt/gemastik-preview/compose.preview.override.yml", "sha256": sha(os.path.join(script_dir, "compose.preview.override.yml"))},
        "previewBootstrap": {"path": "/opt/gemastik-preview/bin/preview-bootstrap.ts", "sha256": sha(os.path.join(script_dir, "preview-bootstrap.ts"))},
        "previewController": {"path": "/opt/gemastik-preview/bin/preview-controller.ts", "sha256": sha(os.path.join(script_dir, "preview-controller.ts"))},
        "previewDependencyBuilder": {"path": "/opt/gemastik-preview/bin/preview-dependency-builder.ts", "sha256": sha(os.path.join(script_dir, "preview-dependency-builder.ts"))},
        "previewCacheFormat": {"path": "/opt/gemastik-preview/bin/preview-cache-format.ts", "sha256": sha(os.path.join(script_dir, "preview-cache-format.ts"))},
        "previewHttpRelay": {"path": "/opt/gemastik-preview/bin/preview-http-relay.ts", "sha256": sha(os.path.join(script_dir, "preview-http-relay.ts"))},
        "previewAiRelay": {"path": "/opt/gemastik-preview/bin/preview-ai-relay.ts", "sha256": sha(os.path.join(script_dir, "preview-ai-relay.ts"))},
        "systemdUnit": {"path": "/etc/systemd/system/gemastik-preview-guest.service", "sha256": sha(os.path.join(script_dir, "gemastik-preview-guest.service"))},
    },
    "isolation": {
        "sshDisabled": True,
        "cloudInitDisabled": True,
        "jitChannel": False,
        "privateHttpChannels": ["preview-platform-http", "preview-ppid-http", "preview-ai-http"],
        "buildControlChannel": "preview-build-control",
        "readonlySeedDisk": True,
        "dockerInsideGuestOnly": True,
        "hostMounts": [],
    },
    "qemu": {
        "systemPath": "${QEMU_SYSTEM_PATH}",
        "systemSha256": "${QEMU_SYSTEM_SHA}",
        "imgPath": "${QEMU_IMG_PATH}",
        "imgSha256": "${QEMU_IMG_SHA}",
    },
    "kernelVersion": "${KERNEL_VERSION}",
}
with open(out + ".tmp", "w") as f:
    json.dump(manifest, f, indent=2, sort_keys=True)
    f.write("\n")
os.chmod(out + ".tmp", 0o644)
os.replace(out + ".tmp", out)
PY
chmod 0644 "$OUTPUT_DIR/preview-manifest.json"
echo "preview guest image: $FINAL_IMG sha256=$IMAGE_SHA size=$IMAGE_SIZE"
