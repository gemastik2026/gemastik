import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  OciBuildCacheError,
  OciBuildCachePolicyError,
  createTrustedSharedPublicationMarker,
  openOciBuildCache,
} from "./oci-build-cache.ts";
import type { OciCacheScope } from "./oci-build-cache.ts";

const SHA = "a".repeat(40);

function withTemp(prefix: string, callback: (root: string) => void): void {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeExport(root: string, name: string, blobs: Record<string, string>): string {
  const exportDir = path.join(root, name);
  mkdirSync(path.join(exportDir, "blobs", "sha256"), { recursive: true });
  writeFileSync(path.join(exportDir, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
  writeFileSync(path.join(exportDir, "index.json"), JSON.stringify({ manifests: [] }));
  for (const [digest, content] of Object.entries(blobs)) {
    writeFileSync(path.join(exportDir, "blobs", "sha256", digest), content);
  }
  return exportDir;
}

function expected(runId = "100") {
  return {
    runId,
    runAttempt: "1",
    sha: SHA,
    targetId: "systems/platform/api/Dockerfile|final",
    platform: "linux/amd64",
    imageDigest: `sha256:${"b".repeat(64)}`,
  };
}

const SHARED: OciCacheScope = { kind: "shared" };
const PRIVATE_ONE: OciCacheScope = { kind: "private", repositoryId: 1279226035, pullNumber: 1 };
const PRIVATE_TWO: OciCacheScope = { kind: "private", repositoryId: 1279226035, pullNumber: 2 };

function trustedShared(key: string): {
  stage: "dependencies";
  provenance: { trustedPublication: ReturnType<typeof createTrustedSharedPublicationMarker> };
} {
  return {
    stage: "dependencies",
    provenance: {
      trustedPublication: createTrustedSharedPublicationMarker({
        source: "preview-isolated-builder",
        compatibilityKey: key,
        controller: "test-controller",
        isolation: "test-isolation",
      }),
    },
  };
}

void test("cache build OCI menduplikasi blob lintas shared dan private", () => {
  withTemp("oci-build-cache-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const first = openOciBuildCache({ cacheRoot });
    const exportDir = writeExport(root, "export-a", {
      ["1".repeat(64)]: "layer-besar-yang-sama",
      ["2".repeat(64)]: "metadata",
    });
    const shared = first.publish({
      scope: SHARED,
      compatibilityKey: "key-a",
      ...trustedShared("key-a"),
      exportDir,
      expected: expected("100"),
    });
    assert.equal(shared.created, true);
    assert.ok(shared.newBlobBytes > 0);
    const second = openOciBuildCache({ cacheRoot });
    const privateResult = second.publish({
      scope: PRIVATE_ONE,
      compatibilityKey: "key-a",
      exportDir,
      expected: expected("101"),
    });
    assert.equal(privateResult.created, true);
    assert.equal(privateResult.newBlobBytes, 0);
    assert.equal(privateResult.reusedBlobBytes, shared.entry.totalSizeBytes);
    const usage = second.usage();
    assert.equal(usage.uniqueBlobBytes, shared.entry.totalSizeBytes);
    assert.equal(usage.entryCount, 2);
    assert.equal(usage.sharedEntryCount, 1);
    assert.equal(usage.privateEntryCount, 1);
    assert.equal(usage.sharedBytes, shared.entry.totalSizeBytes);
    assert.equal(usage.privateBytes, 0);
  });
});

void test("cache build OCI mengisolasi indeks privat dan mematuhi lease saat hapus", () => {
  withTemp("oci-build-cache-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const exportDir = writeExport(root, "export-isolasi", {
      ["3".repeat(64)]: "layer-privat",
    });
    cache.publish({
      scope: SHARED,
      compatibilityKey: "key-shared",
      ...trustedShared("key-shared"),
      exportDir,
      expected: expected(),
    });
    cache.publish({
      scope: PRIVATE_ONE,
      compatibilityKey: "key-privat",
      exportDir,
      expected: expected(),
    });
    const sharedDir = path.join(root, "materialized-shared");
    const sharedResult = cache.materialize({
      scope: SHARED,
      compatibilityKey: "key-shared",
      stage: "dependencies",
      runId: "run-1",
      destinationDir: sharedDir,
    });
    assert.ok(sharedResult);
    assert.equal(
      readFileSync(path.join(sharedDir, "blobs", "sha256", "3".repeat(64)), "utf8"),
      "layer-privat",
    );
    const privateDir = path.join(root, "materialized-private");
    const privateResult = cache.materialize({
      scope: PRIVATE_ONE,
      compatibilityKey: "key-privat",
      runId: "run-2",
      destinationDir: privateDir,
    });
    assert.ok(privateResult);
    assert.ok(cache.releaseLease(sharedResult.leaseId));
    assert.ok(cache.releaseLease(privateResult.leaseId));
    const wrongScope = cache.materialize({
      scope: PRIVATE_TWO,
      compatibilityKey: "key-privat",
      runId: "run-3",
      destinationDir: path.join(root, "materialized-wrong"),
    });
    assert.equal(wrongScope, null);
    const otherKey = cache.materialize({
      scope: SHARED,
      compatibilityKey: "key-privat",
      stage: "dependencies",
      runId: "run-4",
      destinationDir: path.join(root, "materialized-key"),
    });
    assert.equal(otherKey, null);
    const active = cache.materialize({
      scope: PRIVATE_ONE,
      compatibilityKey: "key-privat",
      runId: "run-5",
      destinationDir: path.join(root, "materialized-active"),
    });
    assert.ok(active);
    assert.equal(
      cache.dropPrivateIndex({ kind: "private", repositoryId: 1279226035, pullNumber: 1 }),
      0,
    );
    assert.equal(cache.usage().privateEntryCount, 1);
    assert.ok(cache.releaseLease(active.leaseId));
    assert.equal(cache.usage().privateEntryCount, 0);
    assert.equal(cache.usage().sharedEntryCount, 1);
    const sharedStillWorks = cache.materialize({
      scope: SHARED,
      compatibilityKey: "key-shared",
      stage: "dependencies",
      runId: "run-6",
      destinationDir: path.join(root, "materialized-shared-2"),
    });
    assert.ok(sharedStillWorks);
    assert.ok(cache.releaseLease(sharedStillWorks.leaseId));
  });
});

void test("cache build OCI mengevakuasi LRU dengan proteksi lease dan kuota", () => {
  withTemp("oci-build-cache-", (root) => {
    const cacheRoot = path.join(root, "cache");
    let current = new Date("2027-01-01T00:00:00Z");
    const cache = openOciBuildCache({ cacheRoot, now: () => current });
    const exportOne = writeExport(root, "export-one", { ["4".repeat(64)]: "layer-satu" });
    const exportTwo = writeExport(root, "export-two", { ["5".repeat(64)]: "layer-dua" });
    cache.publish({
      scope: SHARED,
      compatibilityKey: "key-1",
      ...trustedShared("key-1"),
      exportDir: exportOne,
      expected: expected("1"),
    });
    current = new Date("2027-01-01T00:01:00Z");
    cache.publish({
      scope: PRIVATE_ONE,
      compatibilityKey: "key-2",
      exportDir: exportTwo,
      expected: expected("2"),
    });
    const leased = cache.materialize({
      scope: SHARED,
      compatibilityKey: "key-1",
      stage: "dependencies",
      runId: "run-active",
      destinationDir: path.join(root, "materialized-lease"),
    });
    assert.ok(leased);
    const blocked = cache.evict({ maxTotalBytes: 0 });
    assert.equal(blocked.removedEntryIds.includes(leased.entryId), false);
    assert.ok(blocked.remainingBytes > 0);
    current = new Date("2027-01-01T00:02:00Z");
    assert.ok(cache.releaseLease(leased.leaseId));
    const evicted = cache.evict({ maxTotalBytes: 0 });
    assert.equal(evicted.remainingEntryCount, 0);
    assert.equal(evicted.remainingBytes, 0);
    assert.equal(cache.usage().blobCount, 0);
  });
});

void test("cache build OCI menolak ekspor tidak aman dan menangani blob rusak", () => {
  withTemp("oci-build-cache-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const secretExport = writeExport(root, "export-secret", { ["6".repeat(64)]: "layer" });
    writeFileSync(path.join(secretExport, ".env"), "SECRET=1");
    assert.throws(
      () =>
        cache.publish({
          scope: SHARED,
          compatibilityKey: "key-bad",
          ...trustedShared("key-bad"),
          exportDir: secretExport,
          expected: expected(),
        }),
      OciBuildCachePolicyError,
    );
    const symlinkExport = writeExport(root, "export-symlink", { ["7".repeat(64)]: "layer" });
    let symlinkCreated = false;
    try {
      symlinkSync(
        path.join(symlinkExport, "oci-layout"),
        path.join(symlinkExport, "tautan"),
        "file",
      );
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      assert.throws(
        () =>
          cache.publish({
            scope: SHARED,
            compatibilityKey: "key-symlink",
            ...trustedShared("key-symlink"),
            exportDir: symlinkExport,
            expected: expected(),
          }),
        OciBuildCachePolicyError,
      );
    }
    assert.throws(
      () =>
        cache.publish({
          scope: SHARED,
          compatibilityKey: "key-bad-expected",
          ...trustedShared("key-bad-expected"),
          exportDir: writeExport(root, "export-valid", { ["8".repeat(64)]: "layer" }),
          expected: { ...expected(), imageDigest: "sha256:pendek" },
        }),
      OciBuildCachePolicyError,
    );
    const validExport = writeExport(root, "export-corrupt", { ["9".repeat(64)]: "layer-rusak" });
    const published = cache.publish({
      scope: SHARED,
      compatibilityKey: "key-corrupt",
      ...trustedShared("key-corrupt"),
      exportDir: validExport,
      expected: expected(),
    });
    const blobFile = published.entry.files.find((file) => file.path.startsWith("blobs/"));
    assert.ok(blobFile);
    const blob = path.join(cacheRoot, "oci-build", "v1", "blobs", "sha256", blobFile.sha256);
    writeFileSync(blob, "layer-Xusak");
    const missing = cache.materialize({
      scope: SHARED,
      compatibilityKey: "key-corrupt",
      stage: "dependencies",
      runId: "run-corrupt",
      destinationDir: path.join(root, "materialized-corrupt"),
    });
    assert.equal(missing, null);
    assert.equal(cache.usage().entryCount, 0);
    assert.ok(published.entry.id.length > 0);
  });
});

void test("cache build OCI memulihkan blob yatim dan menolak katalog tidak valid", () => {
  withTemp("oci-build-cache-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const cache = openOciBuildCache({ cacheRoot });
    const exportDir = writeExport(root, "export-recover", { ["c".repeat(64)]: "layer" });
    cache.publish({
      scope: SHARED,
      compatibilityKey: "key-recover",
      ...trustedShared("key-recover"),
      exportDir,
      expected: expected(),
    });
    const blobsRoot = path.join(cacheRoot, "oci-build", "v1", "blobs", "sha256");
    writeFileSync(path.join(blobsRoot, "d".repeat(64)), "yatim");
    writeFileSync(path.join(blobsRoot, `${"e".repeat(64)}.tmp-1-abc`), "sementara");
    mkdirSync(path.join(cacheRoot, "oci-build", "v1", "tmp", "sisa"), { recursive: true });
    writeFileSync(path.join(cacheRoot, "oci-build", "v1", "tmp", "sisa", "file"), "x");
    const recovered = cache.recover();
    assert.equal(recovered.removedOrphanBlobs, 1);
    assert.equal(recovered.removedTempFiles, 2);
    const remainingBlobs = readdirSync(blobsRoot).sort();
    assert.equal(remainingBlobs.includes("d".repeat(64)), false);
    assert.equal(
      remainingBlobs.some((name) => name.includes(".tmp-")),
      false,
    );
    assert.equal(remainingBlobs.length, 3);
    assert.equal(existsSync(path.join(cacheRoot, "oci-build", "v1", "tmp", "sisa")), false);
    const catalogFile = path.join(cacheRoot, "oci-build", "v1", "catalog.json");
    const parsed: unknown = JSON.parse(readFileSync(catalogFile, "utf8"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("entries" in parsed) ||
      !Array.isArray(parsed.entries)
    ) {
      throw new Error("Katalog uji tidak valid");
    }
    const entry: unknown = parsed.entries[0];
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("files" in entry) ||
      !Array.isArray(entry.files)
    ) {
      throw new Error("Entri katalog uji tidak valid");
    }
    const first: unknown = entry.files[0];
    if (typeof first !== "object" || first === null) {
      throw new Error("Berkas katalog uji tidak valid");
    }
    entry.files[0] = { ...first, path: "../keluar" };
    writeFileSync(catalogFile, JSON.stringify(parsed, null, 2));
    assert.throws(() => openOciBuildCache({ cacheRoot }).catalog(), OciBuildCacheError);
  });
});
