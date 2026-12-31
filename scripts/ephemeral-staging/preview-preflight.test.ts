import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePreviewPreflight } from "./preview-preflight.ts";

void test("preflight menolak akses perangkat, driver GPU, socket, TLS, dan disk yang tidak memenuhi", () => {
  const requiredCommands = ["git", "mke2fs", "qemu-img"];
  const healthy = evaluatePreviewPreflight({
    requiredCommands,
    gpuDevices: ["0000:01:00.0"],
    minimumFreeBytes: 1000,
    facts: {
      commands: { git: true, mke2fs: true, "qemu-img": true },
      kvmReadable: true,
      vfioReadable: true,
      gpuDrivers: { "0000:01:00.0": "vfio-pci" },
      socketParentWritable: true,
      tlsCertReadable: true,
      tlsKeyReadable: true,
      guestImageDigestBacked: true,
      dependencyDiskReadable: true,
      dependencyManifestValid: true,
      freeBytes: 5000,
    },
  });
  assert.equal(healthy.ok, true, JSON.stringify(healthy.checks));
  const blocked = evaluatePreviewPreflight({
    requiredCommands,
    gpuDevices: ["0000:01:00.0"],
    minimumFreeBytes: 1000,
    facts: {
      commands: { git: true, mke2fs: false, "qemu-img": true },
      kvmReadable: false,
      vfioReadable: false,
      gpuDrivers: { "0000:01:00.0": "nvidia" },
      socketParentWritable: false,
      tlsCertReadable: false,
      tlsKeyReadable: false,
      guestImageDigestBacked: false,
      dependencyDiskReadable: false,
      dependencyManifestValid: false,
      freeBytes: 10,
    },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.checks.filter((check) => !check.ok).length >= 7, true);
});
