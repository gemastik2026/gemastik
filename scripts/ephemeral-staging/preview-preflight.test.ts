import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePreviewPreflight } from "./preview-preflight.ts";

void test("preflight menolak akses perangkat, driver GPU, socket, TLS, dan disk yang tidak memenuhi", () => {
  const requiredCommands = ["git", "mke2fs", "qemu-img"];
  const healthy = evaluatePreviewPreflight({
    requiredCommands,
    minimumFreeBytes: 1000,
    facts: {
      commands: { git: true, mke2fs: true, "qemu-img": true },
      kvmReadable: true,
      ollamaHealthy: true,
      rerankHealthy: true,
      mineruHealthy: true,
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
    minimumFreeBytes: 1000,
    facts: {
      commands: { git: true, mke2fs: false, "qemu-img": true },
      kvmReadable: false,
      ollamaHealthy: false,
      rerankHealthy: false,
      mineruHealthy: false,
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
