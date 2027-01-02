#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${BUILDER_ROOT:-$HOME/.gemastik/cache/preview-builder}"
OUTPUT_DIR="${OUTPUT_DIR:-$HOME/.gemastik/images}"
SHARE_DIR="$ROOT/share"
BUILDER_DISK="$ROOT/builder.qcow2"
SEED_ISO="$ROOT/seed.iso"
SERIAL_LOG="$ROOT/serial.log"
MEMORY_MIB="${BUILDER_MEMORY_MIB:-4096}"
CPUS="${BUILDER_CPUS:-4}"
DISK_GIB="${BUILDER_DISK_GIB:-24}"

for required in qemu-img qemu-system-x86_64 python3 curl sha256sum; do
  command -v "$required" >/dev/null || {
    echo "missing required host command: $required" >&2
    exit 1
  }
done
command -v cloud-localds >/dev/null || command -v genisoimage >/dev/null || command -v mkisofs >/dev/null || {
  echo "missing cloud-localds/genisoimage for NoCloud seed" >&2
  exit 1
}

if [ -d "$ROOT" ]; then
  if [ -f "$SHARE_DIR/done" ] || [ -f "$SHARE_DIR/failed" ]; then
    rm -rf "$ROOT"
  else
    echo "builder state sudah ada dan belum selesai: $ROOT" >&2
    exit 1
  fi
fi
mkdir -p "$SHARE_DIR/out" "$SHARE_DIR/guest" "$OUTPUT_DIR"
cp -a "$SCRIPT_DIR/." "$SHARE_DIR/guest/"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
mkdir -p "$SHARE_DIR/guest/vendor/scripts/ci" "$SHARE_DIR/guest/vendor/scripts/ephemeral-staging"
for controller_file in \
  scripts/ci/build-image.ts \
  scripts/ci/build-cache-inputs.ts \
  scripts/ephemeral-staging/cache.ts \
  scripts/ephemeral-staging/oci-build-cache.ts \
  scripts/ephemeral-staging/util.ts; do
  cp -a "$REPO_ROOT/$controller_file" "$SHARE_DIR/guest/vendor/$controller_file"
done

cat > "$ROOT/user-data" <<'YAML'
#cloud-config
hostname: gemastik-preview-builder
manage_etc_hosts: true
users:
  - name: builder
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    lock_passwd: true
write_files:
  - path: /usr/local/bin/run-gemastik-builder.sh
    permissions: "0755"
    content: |
      #!/usr/bin/env bash
      set -uo pipefail
      exec > >(tee /var/log/gemastik-builder.log) 2>&1
      set -x
      export DEBIAN_FRONTEND=noninteractive
      apt-get update
      apt-get install -y --no-install-recommends qemu-utils cloud-guest-utils e2fsprogs util-linux xz-utils curl ca-certificates kmod "linux-modules-extra-$(uname -r)"
      modprobe nbd max_part=8
      modprobe 9pnet_virtio || modprobe 9pnet || true
      mkdir -p /mnt/share
      mount -t 9p -o trans=virtio,version=9p2000.L gemastik-share /mnt/share
      export WORK_DIR=/var/lib/gemastik-builder-work
      export OUTPUT_DIR=/var/lib/gemastik-builder-out
      if bash -x /mnt/share/guest/build-preview-image.sh; then
        mkdir -p /mnt/share/out
        cp "$OUTPUT_DIR/preview-guest.qcow2" /mnt/share/out/preview-guest.qcow2
        cp "$OUTPUT_DIR/preview-manifest.json" /mnt/share/out/preview-manifest.json
        chmod 0644 /mnt/share/out/preview-guest.qcow2 /mnt/share/out/preview-manifest.json
        touch /mnt/share/done
      else
        sync
        cp /var/log/gemastik-builder.log /mnt/share/build-failure.log 2>/dev/null || true
        touch /mnt/share/failed
      fi
runcmd:
  - [ /usr/local/bin/run-gemastik-builder.sh ]
  - [ systemctl, poweroff ]
YAML

cat > "$ROOT/meta-data" <<'YAML'
instance-id: gemastik-preview-builder-1
local-hostname: gemastik-preview-builder
YAML

if command -v cloud-localds >/dev/null; then
  cloud-localds "$SEED_ISO" "$ROOT/user-data" "$ROOT/meta-data"
else
  SEED_DIR="$ROOT/seed"
  mkdir -p "$SEED_DIR"
  cp "$ROOT/user-data" "$SEED_DIR/user-data"
  cp "$ROOT/meta-data" "$SEED_DIR/meta-data"
  if command -v genisoimage >/dev/null; then
    genisoimage -output "$SEED_ISO" -volid cidata -joliet -rock "$SEED_DIR/user-data" "$SEED_DIR/meta-data"
  else
    mkisofs -output "$SEED_ISO" -volid cidata -joliet -rock "$SEED_DIR/user-data" "$SEED_DIR/meta-data"
  fi
fi

BASE_SUMS="$ROOT/SHA256SUMS"
BASE_IMG="$ROOT/noble-server-cloudimg-amd64.img"
curl -fsSL "https://cloud-images.ubuntu.com/noble/current/SHA256SUMS" -o "$BASE_SUMS"
EXPECTED_BASE_SHA="$(awk '$2 == "*noble-server-cloudimg-amd64.img" || $2 == "noble-server-cloudimg-amd64.img" {print $1; exit}' "$BASE_SUMS")"
test -n "$EXPECTED_BASE_SHA"
curl -fsSL "https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img" -o "$BASE_IMG"
ACTUAL_BASE_SHA="$(sha256sum "$BASE_IMG" | awk '{print $1}')"
if [ "$ACTUAL_BASE_SHA" != "$EXPECTED_BASE_SHA" ]; then
  echo "base image sha256 mismatch" >&2
  exit 1
fi
cp --sparse=always "$BASE_IMG" "$BUILDER_DISK"
qemu-img resize "$BUILDER_DISK" "${DISK_GIB}G" >/dev/null

echo "== booting temporary preview builder VM =="
qemu-system-x86_64 \
  -enable-kvm \
  -cpu host \
  -machine q35 \
  -m "$MEMORY_MIB" \
  -smp "$CPUS" \
  -drive "file=$BUILDER_DISK,if=virtio,format=qcow2" \
  -drive "file=$SEED_ISO,if=virtio,format=raw,readonly=on" \
  -netdev user,id=net0 \
  -device virtio-net-pci,netdev=net0 \
  -virtfs "local,path=$SHARE_DIR,mount_tag=gemastik-share,security_model=none,id=share" \
  -display none \
  -serial "file:$SERIAL_LOG" \
  -no-reboot

if [ ! -f "$SHARE_DIR/done" ] || [ -f "$SHARE_DIR/failed" ]; then
  echo "builder VM gagal; lihat $SERIAL_LOG" >&2
  tail -n 80 "$SERIAL_LOG" >&2 || true
  exit 1
fi

FINAL_IMG="$OUTPUT_DIR/preview-guest.qcow2"
FINAL_MANIFEST="$OUTPUT_DIR/preview-manifest.json"
mv -f "$SHARE_DIR/out/preview-guest.qcow2" "$FINAL_IMG"
mv -f "$SHARE_DIR/out/preview-manifest.json" "$FINAL_MANIFEST"
chmod 0444 "$FINAL_IMG"
python3 - "$FINAL_MANIFEST" "$FINAL_IMG" <<'PY'
import hashlib, json, os, pwd, shutil, sys
manifest_path, image_path = sys.argv[1], sys.argv[2]
with open(manifest_path, "r", encoding="utf-8") as handle:
    manifest = json.load(handle)
stat = os.stat(image_path)
manifest["guestImage"].update({
    "path": image_path,
    "mode": "0444",
    "owner": pwd.getpwuid(stat.st_uid).pw_name,
    "sizeBytes": stat.st_size,
})
def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
qemu_system = shutil.which("qemu-system-x86_64") or "/usr/bin/qemu-system-x86_64"
qemu_img = shutil.which("qemu-img") or "/usr/bin/qemu-img"
manifest["qemu"] = {
    "systemPath": qemu_system,
    "systemSha256": sha256(qemu_system),
    "imgPath": qemu_img,
    "imgSha256": sha256(qemu_img),
}
with open(manifest_path + ".tmp", "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, indent=2, sort_keys=True)
    handle.write("\n")
os.chmod(manifest_path + ".tmp", 0o644)
os.replace(manifest_path + ".tmp", manifest_path)
PY
chmod 0644 "$FINAL_MANIFEST"
echo "preview guest image: $FINAL_IMG sha256=$(sha256sum "$FINAL_IMG" | awk '{print $1}')"
