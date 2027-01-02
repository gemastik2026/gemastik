import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { evictCache, scanCache } from "./cache.ts";
import { createTrustedSharedPublicationMarker, openOciBuildCache } from "./oci-build-cache.ts";

const SHA = "a".repeat(40);

function exportDir(root: string, name: string, blobContent: string): string {
  const directory = path.join(root, name);
  const blob = Buffer.from(blobContent, "utf8");
  const digest = createHash("sha256").update(blob).digest("hex");
  mkdirSync(path.join(directory, "blobs", "sha256"), { recursive: true });
  writeFileSync(path.join(directory, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
  writeFileSync(path.join(directory, "index.json"), '{"manifests":[]}');
  writeFileSync(path.join(directory, "blobs", "sha256", digest), blob);
  return directory;
}

function expected(runId: string) {
  return {
    runId,
    runAttempt: "1",
    sha: SHA,
    targetId: "systems/ai-plane/mineru/Dockerfile|final|linux/amd64",
    platform: "linux/amd64",
    imageDigest: `sha256:${"b".repeat(64)}`,
  };
}

void test("inventaris cache OCI menghitung blob fisik sekali dan kuota privat LRU per PR", () => {
  const root = mkdtempSync(path.join(tmpdir(), "oci-inventaris-"));
  try {
    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const sharedExport = exportDir(root, "shared", "layer-bersama");
    cache.publish({
      scope: { kind: "shared" },
      compatibilityKey: "shared-key",
      stage: "dependencies",
      exportDir: sharedExport,
      expected: expected("1"),
      provenance: {
        trustedPublication: createTrustedSharedPublicationMarker({
          source: "staging-controller",
          compatibilityKey: "shared-key",
          controller: "test",
          isolation: "test",
        }),
      },
    });
    cache.publish({
      scope: { kind: "private", repositoryId: 1, pullNumber: 1 },
      compatibilityKey: "pr-1",
      stage: "runtime",
      exportDir: sharedExport,
      expected: expected("2"),
    });
    const privateExport = exportDir(root, "private-2", "layer-privat-dua");
    cache.publish({
      scope: { kind: "private", repositoryId: 1, pullNumber: 2 },
      compatibilityKey: "pr-2",
      stage: "runtime",
      exportDir: privateExport,
      expected: expected("3"),
    });
    const stats = scanCache(cacheRoot);
    assert.equal(stats.oci.present, true);
    assert.equal(stats.oci.entryCount, 3);
    assert.equal(stats.byClass.oci, stats.oci.physicalBytes);
    assert.ok(stats.oci.privateBytes > 0);
    assert.equal(stats.oci.privateBytesByScope["private:1:1"], 0);
    const result = evictCache({
      cacheRoot,
      quotaBytes: 1024 ** 4,
      ociPrivateQuotas: { "private:1:2": 1 },
    });
    assert.ok(result.oci);
    assert.equal(result.oci.removedEntryIds.length, 1);
    assert.equal(result.oci.privateBytesAfter, 0);
    const after = scanCache(cacheRoot);
    assert.equal(after.oci.entryCount, 2);
    assert.ok(after.oci.sharedBytes > 0);
    assert.equal(after.oci.privateBytesByScope["private:1:1"], 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("cache bersama OCI menolak publikasi tahap runtime", () => {
  const root = mkdtempSync(path.join(tmpdir(), "oci-shared-stage-"));
  try {
    const cache = openOciBuildCache({ cacheRoot: path.join(root, "cache") });
    const exportPath = exportDir(root, "runtime", "layer-runtime");
    assert.throws(
      () =>
        cache.publish({
          scope: { kind: "shared" },
          compatibilityKey: "runtime-key",
          stage: "runtime",
          exportDir: exportPath,
          expected: expected("1"),
        }),
      /dependensi/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
