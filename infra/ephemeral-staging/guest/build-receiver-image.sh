#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK_DIR="${WORK_DIR:-/var/tmp/gemastik-build}"
OUTPUT_DIR="${OUTPUT_DIR:-/var/lib/gemastik-ephemeral/images}"
BASE_URL="https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img"
BASE_SUMS_URL="https://cloud-images.ubuntu.com/noble/current/SHA256SUMS"
RUNNER_API_URL="https://api.github.com/repos/actions/runner/releases/latest"
JIT_UID=1500

MNT="$WORK_DIR/mnt"
BASE_IMG="$WORK_DIR/noble-server-cloudimg-amd64.img"
BASE_SUMS="$WORK_DIR/SHA256SUMS"
RUNNER_TAR="$WORK_DIR/actions-runner-linux-x64.tar.gz"
RUNNER_META="$WORK_DIR/runner-release.json"
BUILD_IMG="$WORK_DIR/receiver-build.qcow2"
NBD_DEV="${NBD_DEV:-/dev/nbd0}"

NBD_CONNECTED=0
MOUNTED=0
BIND_MOUNTS=()

cleanup() {
  set +e
  for ((i=${#BIND_MOUNTS[@]}-1; i>=0; i--)); do
    umount "${BIND_MOUNTS[$i]}" 2>/dev/null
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

for required in curl python3 qemu-img qemu-nbd tar sha256sum chroot mount umount; do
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
if [ -z "$EXPECTED_BASE_SHA" ]; then
  echo "cannot determine base image checksum" >&2
  exit 1
fi
ACTUAL_BASE_SHA="$(sha256sum "$BASE_IMG" | awk '{print $1}')"
if [ "$ACTUAL_BASE_SHA" != "$EXPECTED_BASE_SHA" ]; then
  echo "base image sha256 mismatch: $ACTUAL_BASE_SHA != $EXPECTED_BASE_SHA" >&2
  exit 1
fi
echo "base sha256=$ACTUAL_BASE_SHA"

echo "== download latest actions runner =="
curl -fsSL "$RUNNER_API_URL" -o "$RUNNER_META"
RUNNER_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tag_name"])' "$RUNNER_META")"
RUNNER_URL="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(next(a["browser_download_url"] for a in d["assets"] if "linux-x64" in a["name"] and a["name"].endswith(".tar.gz") and not a["name"].endswith(".sha256")))' "$RUNNER_META")"
if [ ! -s "$RUNNER_TAR" ]; then
  curl -fsSL "$RUNNER_URL" -o "$RUNNER_TAR"
fi
RUNNER_SHA="$(sha256sum "$RUNNER_TAR" | awk '{print $1}')"
echo "runner version=$RUNNER_VERSION sha256=$RUNNER_SHA"

echo "== prepare qcow2 image =="
rm -f "$BUILD_IMG"
cp --sparse=always "$BASE_IMG" "$BUILD_IMG"
modprobe nbd max_part=8
qemu-nbd --disconnect "$NBD_DEV" >/dev/null 2>&1 || true
qemu-nbd --connect="$NBD_DEV" "$BUILD_IMG"
NBD_CONNECTED=1
sleep 1
mkdir -p "$MNT"
mount "${NBD_DEV}p1" "$MNT"
mkdir -p "$MNT/boot"
mount "${NBD_DEV}p16" "$MNT/boot"
MOUNTED=1

echo "== bind mounts and chroot setup =="
mkdir -p "$MNT/dev/pts" "$MNT/proc" "$MNT/sys" "$MNT/run"
mount --bind /dev "$MNT/dev"
BIND_MOUNTS+=("$MNT/dev")
mount --bind /dev/pts "$MNT/dev/pts"
BIND_MOUNTS+=("$MNT/dev/pts")
mount -t proc proc "$MNT/proc"
BIND_MOUNTS+=("$MNT/proc")
mount -t sysfs sysfs "$MNT/sys"
BIND_MOUNTS+=("$MNT/sys")

echo "== install guest files =="
install -d -o root -g root -m 0755 "$MNT/opt/gemastik-jit" "$MNT/opt/gemastik-jit/bin" "$MNT/etc/gemastik-jit"
install -o root -g root -m 0755 "$SCRIPT_DIR/wait-for-status.py" "$MNT/opt/gemastik-jit/bin/wait-for-status"
install -o root -g root -m 0755 "$SCRIPT_DIR/read-jit-line.py" "$MNT/opt/gemastik-jit/bin/read-jit-line"
install -o root -g root -m 0755 "$SCRIPT_DIR/guest-init.sh" "$MNT/opt/gemastik-jit/bin/guest-init.sh"
install -o root -g root -m 0644 "$SCRIPT_DIR/gemastik-jit-guest.service" "$MNT/etc/systemd/system/gemastik-jit-guest.service"
install -d -o root -g root -m 0755 "$MNT/etc/udev/rules.d"
install -o root -g root -m 0644 /dev/null "$MNT/etc/udev/rules.d/70-gemastik-virtio-ports.rules"
printf '%s\n' \
  'SUBSYSTEM=="virtio-ports", KERNEL=="vport*", ATTR{name}=="gemastik-jit", GROUP="jit", MODE="0660"' \
  'SUBSYSTEM=="virtio-ports", KERNEL=="vport*", ATTR{name}=="gemastik-result", GROUP="jit", MODE="0660"' \
  > "$MNT/etc/udev/rules.d/70-gemastik-virtio-ports.rules"
UDEV_RULE_SHA="$(sha256sum "$MNT/etc/udev/rules.d/70-gemastik-virtio-ports.rules" | awk '{print $1}')"
mkdir -p "$MNT/etc/systemd/system/multi-user.target.wants"
ln -sf /etc/systemd/system/gemastik-jit-guest.service "$MNT/etc/systemd/system/multi-user.target.wants/gemastik-jit-guest.service"

if ! chroot "$MNT" id jit >/dev/null 2>&1; then
  chroot "$MNT" useradd --uid "$JIT_UID" --create-home --shell /bin/bash jit
  chroot "$MNT" passwd -l jit >/dev/null
fi
JIT_UID_ACTUAL="$(chroot "$MNT" id -u jit)"
JIT_GID_ACTUAL="$(chroot "$MNT" id -g jit)"
chmod 0750 "$MNT/home/jit"

rm -rf "$MNT/opt/gemastik-jit/runner"
install -d -o "$JIT_UID_ACTUAL" -g "$JIT_GID_ACTUAL" -m 0755 "$MNT/opt/gemastik-jit/runner"
tar -xzf "$RUNNER_TAR" -C "$MNT/opt/gemastik-jit/runner" --no-same-owner
chown -R "$JIT_UID_ACTUAL:$JIT_GID_ACTUAL" "$MNT/opt/gemastik-jit/runner"
chmod 0755 "$MNT/opt/gemastik-jit/runner/run.sh" "$MNT/opt/gemastik-jit/runner/config.sh"

echo "== disable cloud-init, sshd and unnecessary boot units =="
touch "$MNT/etc/cloud/cloud-init.disabled"
printf 'gemastik-jit-receiver\n' > "$MNT/etc/hostname"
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
printf 'PermitRootLogin no\nPasswordAuthentication no\n' > "$MNT/etc/ssh/sshd_config.d/99-gemastik.conf"
: > "$MNT/etc/machine-id"

echo "== cleanup apt caches and verify guest files =="
rm -f "$MNT/var/cache/apt/archives/"*.deb
test -f "$MNT/opt/gemastik-jit/bin/wait-for-status"
test ! -L "$MNT/opt/gemastik-jit/bin/wait-for-status"
test -x "$MNT/opt/gemastik-jit/bin/wait-for-status"
test -x "$MNT/opt/gemastik-jit/bin/read-jit-line"
test -x "$MNT/opt/gemastik-jit/bin/guest-init.sh"
test -x "$MNT/opt/gemastik-jit/runner/run.sh"
test -f "$MNT/opt/gemastik-jit/runner/bin/Runner.Listener"
test -f "$MNT/opt/gemastik-jit/runner/bin/Runner.Listener.dll" || true
test -f "$MNT/etc/udev/rules.d/70-gemastik-virtio-ports.rules"
test -e "$MNT/etc/cloud/cloud-init.disabled"
test -L "$MNT/etc/systemd/system/multi-user.target.wants/gemastik-jit-guest.service"
echo "root filesystem free space:"
df -h "$MNT" | tail -1
KERNEL_VERSION="$(basename "$(ls -d "$MNT"/usr/lib/modules/* 2>/dev/null | head -n1)")"
test -n "$KERNEL_VERSION"

echo "== unmount and finalize image =="
for ((i=${#BIND_MOUNTS[@]}-1; i>=0; i--)); do
  umount "${BIND_MOUNTS[$i]}"
done
BIND_MOUNTS=()
umount "$MNT/boot"
umount "$MNT"
MOUNTED=0
qemu-nbd --disconnect "$NBD_DEV" >/dev/null
NBD_CONNECTED=0

FINAL_IMG="$OUTPUT_DIR/receiver.qcow2"
rm -f "$FINAL_IMG"
install -o root -g root -m 0644 "$BUILD_IMG" "$FINAL_IMG"
chown root:root "$FINAL_IMG"
chmod 0444 "$FINAL_IMG"
IMAGE_SHA="$(sha256sum "$FINAL_IMG" | awk '{print $1}')"
IMAGE_SIZE="$(stat -c %s "$FINAL_IMG")"
QEMU_SYSTEM_PATH="$(command -v qemu-system-x86_64)"
QEMU_IMG_PATH="$(command -v qemu-img)"
QEMU_SYSTEM_SHA="$(sha256sum "$QEMU_SYSTEM_PATH" | awk '{print $1}')"
QEMU_IMG_SHA="$(sha256sum "$QEMU_IMG_PATH" | awk '{print $1}')"
QEMU_VERSION="$(qemu-system-x86_64 --version | head -n1)"
QEMU_IMG_VERSION="$(qemu-img --version | head -n1)"
NODE_VERSION="$(node --version 2>/dev/null || echo unavailable)"

python3 - "$OUTPUT_DIR/manifest.json" "$SCRIPT_DIR" <<PY
import hashlib, json, os, sys, datetime
out = sys.argv[1]
script_dir = sys.argv[2]
def file_sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''):
            h.update(chunk)
    return h.hexdigest()
manifest = {
    "schemaVersion": 1,
    "builtAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "guestImage": {
        "path": "${FINAL_IMG}",
        "sha256": "${IMAGE_SHA}",
        "sizeBytes": int("${IMAGE_SIZE}"),
        "mode": "0444",
        "owner": "root:root",
    },
    "baseImage": {
        "url": "${BASE_URL}",
        "sha256": "${ACTUAL_BASE_SHA}",
        "sha256SumsUrl": "${BASE_SUMS_URL}",
    },
    "runner": {
        "version": "${RUNNER_VERSION}",
        "url": "${RUNNER_URL}",
        "sha256": "${RUNNER_SHA}",
        "installPath": "/opt/gemastik-jit/runner",
        "user": "jit",
        "uid": int("${JIT_UID_ACTUAL}"),
    },
    "guestScripts": {
        "waitForStatus": {"path": "/opt/gemastik-jit/bin/wait-for-status", "sha256": file_sha(os.path.join(script_dir, "wait-for-status.py"))},
        "readJitLine": {"path": "/opt/gemastik-jit/bin/read-jit-line", "sha256": file_sha(os.path.join(script_dir, "read-jit-line.py"))},
        "guestInit": {"path": "/opt/gemastik-jit/bin/guest-init.sh", "sha256": file_sha(os.path.join(script_dir, "guest-init.sh"))},
        "systemdUnit": {"path": "/etc/systemd/system/gemastik-jit-guest.service", "sha256": file_sha(os.path.join(script_dir, "gemastik-jit-guest.service"))},
        "udevRule": {"path": "/etc/udev/rules.d/70-gemastik-virtio-ports.rules", "sha256": "${UDEV_RULE_SHA}"},
    },
    "kernel": {"version": "${KERNEL_VERSION}", "virtioBuiltin": ["virtio_pci", "virtio_net", "virtio_blk", "virtio_console"]},
    "qemu": {
        "systemPath": "${QEMU_SYSTEM_PATH}",
        "systemVersion": "${QEMU_VERSION}",
        "systemSha256": "${QEMU_SYSTEM_SHA}",
        "imgPath": "${QEMU_IMG_PATH}",
        "imgVersion": "${QEMU_IMG_VERSION}",
        "imgSha256": "${QEMU_IMG_SHA}",
        "streamFraming": "4-byte big-endian length prefix per Ethernet frame",
    },
    "hostNodeVersion": "${NODE_VERSION}",
}
with open(out + '.tmp', 'w') as f:
    json.dump(manifest, f, indent=2, sort_keys=True)
    f.write('\n')
os.chmod(out + '.tmp', 0o644)
os.replace(out + '.tmp', out)
PY
chown root:root "$OUTPUT_DIR/manifest.json"
chmod 0644 "$OUTPUT_DIR/manifest.json"
echo "final image: $FINAL_IMG sha256=$IMAGE_SHA size=$IMAGE_SIZE"
