import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CACHE_CLASS_QUOTAS,
  CACHE_QUOTA_BYTES,
  CacheIntegrityError,
  CachePolicyError,
  acquireCacheEntry,
  cacheEntryPath,
  collectFileEntries,
  contentDigest,
  ensureCacheCapacity,
  evictCache,
  markCacheEntriesProtected,
  modelCacheSpecifications,
  publishBuildCache,
  publishCacheEntry,
  recordDiskUsageSample,
  scanCache,
  validateRerankerChecksumManifest,
  verifyCacheEntry,
  writeBuildCacheMetadata,
} from "./ephemeral-staging/cache.ts";
import {
  cleanupInventoryResources,
  createDockerCleanupAdapter,
  createRunInventory,
  generateStagingOverrides,
  getHostQuarantine,
  heartbeatHostLock,
  heartbeatLease,
  loadRunInventory,
  parseNvidiaSmiOutput,
  runWatchdog,
  startRun,
  validateComposeConfig,
  validateGitSha,
  validateRunIdentity,
  verifyCleanupEvidence,
  verifyGpuIdentity,
  verifyPromotionGate,
  waitForGpuAvailability,
  acquireHostLock,
  releaseHostLock,
  buildStagingEnvironment,
  deriveRunPaths,
  quarantineHost,
  signCleanupEvidence,
  finalizeRun,
} from "./ephemeral-staging/runtime.ts";
import {
  approveBuildCachePublication,
  resolveSuiteRuntimePath,
  runIsolatedSupervisedJob,
  runSupervisedJob,
  runTrustedStagingSuite,
  sanitizeDiagnosticText,
  supervisorPreflight,
  verifyModelCache,
  waitForRunnerAssignment,
  writeSanitizedDiagnostic,
} from "./ephemeral-staging/supervisor.ts";
import {
  expectationFromProvisioning,
  fetchRunnerAssignment,
  readRunnerProvisioningRecord,
  runnerProvisioningRecordFile,
  signRunnerProvisioningRecord,
  verifyRunnerAssignmentEvidence,
  verifyRunnerAssignmentEvidenceFile,
  verifySignedRunnerProvisioningRecord,
} from "./ephemeral-staging/assignment.ts";
import type {
  AssignmentExpectation,
  RunnerProvisioningPayload,
} from "./ephemeral-staging/assignment.ts";
import {
  buildGpuRuntimeSpec,
  buildJitReceiverVmSpec,
  createIsolationProof,
  validateGpuRuntimeSpec,
  validateIsolationPair,
  validateJitIsolationProof,
  validateJitReceiverVmSpec,
  verifyObservedReceiverVm,
} from "./ephemeral-staging/isolation.ts";
import type {
  GpuRuntimeSpec,
  JitReceiverVmSpec,
  ReceiverVmHandle,
  RunnerVmController,
} from "./ephemeral-staging/isolation.ts";
import type { CleanupAdapter, StartedRun } from "./ephemeral-staging/runtime.ts";
import {
  dockerBuildArgs,
  normalizeCacheBackend,
  parseArgs,
  parseBuildxMetadataDigest,
  parseMatrix,
  readBuildxMetadataDigest,
  selectCacheFromDirs,
  validateBuildArgs,
  validateCacheReference,
} from "./ci/build-image.ts";
import { resolveBuildCacheInputs } from "./ci/build-cache-inputs.ts";
import {
  allocateStagingLoopbackPorts,
  linkStagingModelCache,
  linkStagingPlaywrightCache,
} from "./ephemeral-staging/host-worker.ts";
import {
  createTrustedSharedPublicationMarker,
  openOciBuildCache,
} from "./ephemeral-staging/oci-build-cache.ts";
import { isRecord, sha256Text } from "./ephemeral-staging/util.ts";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const IMAGE_DIGEST = `sha256:${"c".repeat(64)}`;

function trustedShared(key: string): {
  stage: "dependencies";
  provenance: { trustedPublication: ReturnType<typeof createTrustedSharedPublicationMarker> };
} {
  return {
    stage: "dependencies",
    provenance: {
      trustedPublication: createTrustedSharedPublicationMarker({
        source: "staging-controller",
        compatibilityKey: key,
        controller: "test-controller",
        isolation: "test-isolation",
      }),
    },
  };
}

function withTemp<T>(prefix: string, callback: (root: string) => T): T {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function withTempAsync<T>(
  prefix: string,
  callback: (root: string) => Promise<T>,
): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    return await callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeFile(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function allocatedDirectoryBytes(directory: string): number {
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.blocks > 0 ? stat.blocks * 512 : stat.size;
  if (!stat.isDirectory()) return 0;
  let total = 0;
  for (const name of readdirSync(directory)) {
    total += allocatedDirectoryBytes(path.join(directory, name));
  }
  return total;
}

void test("Cache mengambil, memverifikasi, dan memakai ulang artefak", () => {
  withTemp("ephemeral-cache-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const spec = {
      className: "pip",
      key: "pip:py313:linux-amd64:hash",
      protectedBy: ["ref:staging"],
    };
    let fetchCount = 0;
    const first = acquireCacheEntry({
      cacheRoot,
      spec,
      fetch: (destination) => {
        fetchCount += 1;
        writeFile(path.join(destination, "wheel.whl"), "wheel-content");
      },
    });
    assert.equal(first.hit, false);
    assert.equal(first.fetched, true);
    assert.deepEqual(
      first.manifest?.files.map((file) => file.path),
      ["wheel.whl"],
    );
    const second = acquireCacheEntry({
      cacheRoot,
      spec,
      fetch: () => {
        fetchCount += 1;
        throw new Error("tidak boleh mengambil ulang");
      },
    });
    assert.equal(second.hit, true);
    assert.equal(fetchCount, 1);
    assert.equal(readFileSync(path.join(second.contentPath, "wheel.whl"), "utf8"), "wheel-content");
    const verified = verifyCacheEntry(cacheEntryPath(cacheRoot, "pip", spec.key), spec.key);
    assert.equal(verified.ok, true);
    assert.equal(scanCache(cacheRoot).byClass.pip > 0, true);
  });
});

void test("Cache mengkarantina entri rusak lalu mengambil ulang dan gagal jika verifikasi tetap gagal", () => {
  withTemp("ephemeral-cache-corrupt-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const spec = {
      className: "models" as const,
      key: "mineru:test@rev",
      expectedFiles: [
        {
          path: "weights.bin",
          sizeBytes: 7,
          sha256: sha256Text("weights"),
        },
      ],
    };
    const acquired = acquireCacheEntry({
      cacheRoot,
      spec,
      fetch: (destination) => {
        writeFile(path.join(destination, "weights.bin"), "weights");
      },
    });
    assert.equal(acquired.hit, false);
    const entryDir = cacheEntryPath(cacheRoot, "models", spec.key);
    writeFile(path.join(entryDir, "content", "weights.bin"), "rusak!!");
    const refetched = acquireCacheEntry({
      cacheRoot,
      spec,
      fetch: (destination) => {
        writeFile(path.join(destination, "weights.bin"), "weights");
      },
    });
    assert.equal(refetched.hit, false);
    assert.equal(refetched.quarantinedPaths.length, 1);
    assert.equal(existsSync(refetched.quarantinedPaths[0] ?? ""), true);
    const entryDir2 = cacheEntryPath(cacheRoot, "models", spec.key);
    writeFile(path.join(entryDir2, "content", "weights.bin"), "salah!!");
    assert.throws(
      () =>
        acquireCacheEntry({
          cacheRoot,
          spec,
          fetch: (destination) => {
            writeFile(path.join(destination, "weights.bin"), "salah!!");
          },
        }),
      CacheIntegrityError,
    );
    const quarantineEntries = scanCache(cacheRoot);
    assert.equal(quarantineEntries.entryCount, 0);
  });
});

void test("Mode cold tidak membaca atau menulis cache bersama", () => {
  withTemp("ephemeral-cache-cold-", (root) => {
    const cacheRoot = path.join(root, "shared-cache");
    const coldRoot = path.join(root, "cold-run");
    const spec = { className: "npm", key: "npm:lock-hash" };
    acquireCacheEntry({
      cacheRoot,
      spec,
      fetch: (destination) => {
        writeFile(path.join(destination, "package.tgz"), "warm");
      },
    });
    const before = readFileSync(
      path.join(cacheEntryPath(cacheRoot, "npm", spec.key), "content", "package.tgz"),
      "utf8",
    );
    const cold = acquireCacheEntry({
      cacheRoot,
      coldRoot,
      mode: "cold",
      spec: { ...spec, key: "npm:lock-hash-cold" },
      fetch: (destination) => {
        writeFile(path.join(destination, "package.tgz"), "cold");
      },
    });
    assert.equal(cold.cold, true);
    assert.equal(cold.hit, false);
    assert.equal(
      readFileSync(
        path.join(cacheEntryPath(cacheRoot, "npm", spec.key), "content", "package.tgz"),
        "utf8",
      ),
      before,
    );
    assert.equal(existsSync(cacheEntryPath(cacheRoot, "npm", "npm:lock-hash-cold")), false);
    const second = acquireCacheEntry({
      cacheRoot,
      coldRoot,
      mode: "cold",
      spec: { ...spec, key: "npm:lock-hash-cold" },
      fetch: (destination) => {
        writeFile(path.join(destination, "package.tgz"), "cold-kedua");
      },
    });
    assert.equal(second.hit, false);
    assert.equal(second.fetched, true);
  });
});

void test("Publikasi cache menolak asal tidak tepercaya dan menerima supervisor", () => {
  withTemp("ephemeral-cache-publish-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const source = path.join(root, "source");
    writeFile(path.join(source, "blob"), "payload");
    const spec = { className: "playwright", key: "playwright:chromium:linux" };
    assert.throws(
      () =>
        publishCacheEntry({
          cacheRoot,
          spec,
          sourceDir: source,
          origin: "runner",
        }),
      CachePolicyError,
    );
    assert.throws(
      () =>
        publishCacheEntry({
          cacheRoot,
          spec,
          sourceDir: source,
          origin: "pr",
        }),
      CachePolicyError,
    );
    const manifest = publishCacheEntry({
      cacheRoot,
      origin: "supervisor",
      spec,
      sourceDir: source,
    });
    assert.equal(manifest.key, spec.key);
    const verified = verifyCacheEntry(cacheEntryPath(cacheRoot, "playwright", spec.key), spec.key);
    assert.equal(verified.ok, true);
    const again = publishCacheEntry({
      cacheRoot,
      origin: "supervisor",
      spec,
      sourceDir: source,
    });
    assert.equal(contentDigest(again.files), contentDigest(manifest.files));
    assert.equal(
      markCacheEntriesProtected(cacheRoot, { keys: [spec.key], tagToAdd: "ref:main" }),
      1,
    );
    assert.ok(
      verifyCacheEntry(
        cacheEntryPath(cacheRoot, "playwright", spec.key),
        spec.key,
      ).manifest?.protectedBy.includes("ref:main"),
    );
  });
});

void test("LRU cache mulai pada 80 persen kuota dan melindungi main, staging, run aktif", () => {
  withTemp("ephemeral-cache-lru-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const makeEntry = (key: string, content: string, protectedBy: string[], at: string) => {
      const source = path.join(root, `src-${key}`);
      writeFile(path.join(source, key), content);
      publishCacheEntry({
        cacheRoot,
        origin: "supervisor",
        spec: { className: "npm", key, protectedBy },
        sourceDir: source,
        now: () => new Date(at),
      });
    };
    makeEntry("protected-main", "x".repeat(100), ["ref:main"], "2026-01-01T00:00:00Z");
    makeEntry("protected-staging", "x".repeat(100), ["ref:staging"], "2026-01-02T00:00:00Z");
    makeEntry("protected-run", "x".repeat(100), ["run:run-1"], "2026-01-03T00:00:00Z");
    makeEntry("old-unprotected", "x".repeat(100), [], "2026-01-04T00:00:00Z");
    makeEntry("new-unprotected", "x".repeat(100), [], "2026-01-05T00:00:00Z");
    const stats = scanCache(cacheRoot);
    const total = stats.totalBytes;
    const result = evictCache({
      cacheRoot,
      quotaBytes: Math.floor(total / 0.8) - 100,
      activeRuns: ["run-1"],
    });
    assert.equal(result.started, true);
    const remaining = scanCache(cacheRoot).entries.map((entry) => entry.key);
    assert.ok(remaining.includes("protected-main"));
    assert.ok(remaining.includes("protected-staging"));
    assert.ok(remaining.includes("protected-run"));
    assert.ok(!remaining.includes("old-unprotected"));
    assert.equal(result.byClassBefore.npm, total);
    assert.equal(result.evicted.length, 1);
  });
});

void test("Kapasitas cache memeriksa ruang bebas 120 GiB dan dapat diblokir", () => {
  withTemp("ephemeral-cache-capacity-", (root) => {
    const cacheRoot = path.join(root, "cache");
    mkdirSync(cacheRoot, { recursive: true });
    const blocked = ensureCacheCapacity({
      cacheRoot,
      modelStorageRoot: root,
      minFreeBytes: 120 * 1024 ** 3,
      reservedTempBytes: 10 * 1024 ** 3,
      probe: () => ({ freeBytes: 125 * 1024 ** 3, totalBytes: 200 * 1024 ** 3, path: root }),
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.reason ?? "", /tidak cukup/);
    let probedPath = "";
    const allowed = ensureCacheCapacity({
      cacheRoot,
      modelStorageRoot: root,
      minFreeBytes: 120 * 1024 ** 3,
      reservedTempBytes: 10 * 1024 ** 3,
      probe: (directory) => {
        probedPath = directory;
        return { freeBytes: 140 * 1024 ** 3, totalBytes: 200 * 1024 ** 3, path: root };
      },
    });
    assert.equal(allowed.ok, true);
    assert.equal(probedPath, path.resolve(cacheRoot));
    const peak = recordDiskUsageSample({
      stateFile: path.join(root, "peak.json"),
      cacheRoot,
      probe: () => ({ freeBytes: 140 * 1024 ** 3, totalBytes: 200 * 1024 ** 3, path: root }),
    });
    assert.equal(peak.peakUsedBytes, 60 * 1024 ** 3);
    assert.equal(CACHE_QUOTA_BYTES, 200 * 1024 ** 3);
    assert.equal(CACHE_CLASS_QUOTAS.models + CACHE_CLASS_QUOTAS.oci, 160 * 1024 ** 3);
  });
});

void test("Cache menghitung oci-build/v1 satu kali pada kelas OCI", () => {
  withTemp("ephemeral-cache-oci-count-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const oci = openOciBuildCache({ cacheRoot, now: () => new Date("2027-01-01T00:00:00Z") });
    const blob = "layer-oci-bersama";
    const makeExport = (name: string): string => {
      const exportDir = path.join(root, name);
      writeFile(path.join(exportDir, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
      writeFile(path.join(exportDir, "index.json"), JSON.stringify({ manifests: [] }));
      writeFile(path.join(exportDir, "blobs", "sha256", sha256Text(blob)), blob);
      return exportDir;
    };
    const expected = {
      runId: "1",
      runAttempt: "1",
      sha: SHA_A,
      targetId: "target",
      platform: "linux/amd64",
      imageDigest: IMAGE_DIGEST,
    };
    oci.publish({
      scope: { kind: "shared" },
      compatibilityKey: "key-1",
      ...trustedShared("key-1"),
      exportDir: makeExport("oci-export-1"),
      expected,
    });
    oci.publish({
      scope: { kind: "shared" },
      compatibilityKey: "key-2",
      ...trustedShared("key-2"),
      exportDir: makeExport("oci-export-2"),
      expected,
    });
    const source = path.join(root, "npm-source");
    writeFile(path.join(source, "package.tgz"), "npm");
    publishCacheEntry({
      cacheRoot,
      origin: "supervisor",
      spec: { className: "npm", key: "npm:test" },
      sourceDir: source,
    });
    const stats = scanCache(cacheRoot);
    assert.equal(stats.oci.present, true);
    assert.equal(stats.oci.entryCount, 2);
    assert.equal(stats.byClass.oci, stats.oci.physicalBytes);
    assert.equal(
      stats.oci.physicalBytes,
      allocatedDirectoryBytes(path.join(cacheRoot, "oci-build", "v1")),
    );
    assert.ok(stats.byClass.oci > 0);
    assert.equal(stats.totalBytes, stats.byClass.oci + stats.byClass.npm);
  });
});

void test("Eviction LRU mengintegrasikan cache build OCI dan melindungi lease", () => {
  withTemp("ephemeral-cache-oci-lru-", (root) => {
    const cacheRoot = path.join(root, "cache");
    let current = new Date("2027-01-01T00:00:00Z");
    const oci = openOciBuildCache({ cacheRoot, now: () => current });
    const publish = (name: string, content: string, protectedBy?: string[]) => {
      const exportDir = path.join(root, name);
      writeFile(path.join(exportDir, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
      writeFile(path.join(exportDir, "index.json"), JSON.stringify({ manifests: [] }));
      writeFile(path.join(exportDir, "blobs", "sha256", sha256Text(content)), content);
      current = new Date(current.getTime() + 60_000);
      return oci.publish({
        scope: { kind: "shared" },
        compatibilityKey: name,
        ...trustedShared(name),
        exportDir,
        expected: {
          runId: "1",
          runAttempt: "1",
          sha: SHA_A,
          targetId: "target",
          platform: "linux/amd64",
          imageDigest: IMAGE_DIGEST,
        },
        ...(protectedBy ? { protectedBy } : {}),
      });
    };
    const oldEntry = publish("old", "old-content");
    const leasedEntry = publish("leased", "leased-content");
    const protectedEntry = publish("protected", "protected-content", ["ref:staging"]);
    const newEntry = publish("new", "new-content");
    const materialized = oci.materialize({
      scope: { kind: "shared" },
      compatibilityKey: "leased",
      stage: "dependencies",
      runId: "run-1",
      destinationDir: path.join(root, "materialized"),
    });
    assert.ok(materialized);
    const before = scanCache(cacheRoot);
    const result = evictCache({ cacheRoot, classQuotas: { oci: 0 } });
    const removedOciEntryIds = result.oci?.removedEntryIds ?? [];
    assert.equal(
      result.evicted.some((entry) => entry.className === "oci"),
      true,
    );
    assert.equal(removedOciEntryIds.includes(oldEntry.entry.id), true);
    assert.equal(removedOciEntryIds.includes(newEntry.entry.id), true);
    assert.equal(removedOciEntryIds.includes(leasedEntry.entry.id), false);
    assert.equal(removedOciEntryIds.includes(protectedEntry.entry.id), false);
    assert.ok(
      removedOciEntryIds.indexOf(oldEntry.entry.id) < removedOciEntryIds.indexOf(newEntry.entry.id),
    );
    const after = scanCache(cacheRoot);
    assert.equal(after.oci.entryCount, 2);
    assert.equal(result.byClassAfter.oci, after.byClass.oci);
    assert.equal(result.totalBytesAfter, after.totalBytes);
    assert.ok(before.byClass.oci > after.byClass.oci);
  });
});

void test("LRU global membandingkan umur entri OCI dan legacy", () => {
  withTemp("ephemeral-cache-oci-legacy-lru-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const oci = openOciBuildCache({ cacheRoot, now: () => new Date("2027-01-01T00:00:00Z") });
    const exportDir = path.join(root, "oci-old");
    writeFile(path.join(exportDir, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
    writeFile(path.join(exportDir, "index.json"), JSON.stringify({ manifests: [] }));
    writeFile(path.join(exportDir, "blobs", "sha256", sha256Text("oci-lama")), "oci-lama");
    const published = oci.publish({
      scope: { kind: "shared" },
      compatibilityKey: "oci-old",
      ...trustedShared("oci-old"),
      exportDir,
      expected: {
        runId: "1",
        runAttempt: "1",
        sha: SHA_A,
        targetId: "target",
        platform: "linux/amd64",
        imageDigest: IMAGE_DIGEST,
      },
    });
    const source = path.join(root, "legacy-source");
    writeFile(path.join(source, "payload.bin"), "legacy-baru");
    publishCacheEntry({
      cacheRoot,
      origin: "supervisor",
      spec: { className: "npm", key: "legacy-new" },
      sourceDir: source,
      now: () => new Date("2027-01-02T00:00:00Z"),
    });
    const before = scanCache(cacheRoot);
    const result = evictCache({
      cacheRoot,
      quotaBytes: before.totalBytes - 1,
      evictionStartRatio: 1,
    });
    assert.equal(result.oci?.removedEntryIds.includes(published.entry.id), true);
    assert.equal(
      result.evicted.some((entry) => entry.className === "oci"),
      true,
    );
    const after = scanCache(cacheRoot);
    assert.equal(after.oci.entryCount, 0);
    assert.equal(
      after.entries.some((entry) => entry.key === "legacy-new"),
      true,
    );
  });
});

void test("Admission kapasitas filesystem memicu eviction LRU aktual", () => {
  withTemp("ephemeral-cache-fs-admission-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const makeEntry = (key: string, content: string, at: string) => {
      const source = path.join(root, `source-${key}`);
      writeFile(path.join(source, "payload.bin"), content);
      publishCacheEntry({
        cacheRoot,
        origin: "supervisor",
        spec: { className: "npm", key },
        sourceDir: source,
        now: () => new Date(at),
      });
    };
    makeEntry("old", "x".repeat(400), "2026-01-01T00:00:00Z");
    makeEntry("new", "y".repeat(400), "2026-01-02T00:00:00Z");
    const stats = scanCache(cacheRoot);
    const oldEntry = stats.entries.find((entry) => entry.key === "old");
    assert.ok(oldEntry);
    const minFreeBytes = 1000;
    const initialTotal = stats.totalBytes;
    let probeCalls = 0;
    const result = ensureCacheCapacity({
      cacheRoot,
      modelStorageRoot: root,
      minFreeBytes,
      probe: (directory) => {
        probeCalls += 1;
        const currentTotal = scanCache(cacheRoot).totalBytes;
        return {
          freeBytes: minFreeBytes - oldEntry.sizeBytes + (initialTotal - currentTotal),
          totalBytes: 100_000,
          path: directory,
        };
      },
    });
    assert.equal(result.ok, true);
    assert.ok(probeCalls >= 2);
    assert.ok(result.eviction?.evicted.some((entry) => entry.key === "old"));
    const remaining = scanCache(cacheRoot).entries.map((entry) => entry.key);
    assert.equal(remaining.includes("old"), false);
    assert.equal(remaining.includes("new"), true);
  });
});

void test("Lock model dan manifest reranker divalidasi termasuk checksum", () => {
  withTemp("ephemeral-models-", (root) => {
    const lockPath = path.join(root, "models.lock.json");
    const files = {
      "config.json": { bytes: 2, sha256: sha256Text("{}") },
      "model.safetensors": { bytes: 4, sha256: sha256Text("data") },
    };
    writeFile(
      lockPath,
      JSON.stringify({
        ollama: { "gemma4:26b": { digest: "d".repeat(64), size: 12345 } },
        mineru: {
          "opendatalab/MinerU-4_models_torch": "e".repeat(40),
          files: { "Layout/model.bin": { bytes: 3, sha256: sha256Text("abc") } },
        },
        reranker: {
          repository: "https://huggingface.co/BAAI/bge-reranker-v2-m3",
          revision: "f".repeat(40),
        },
      }),
    );
    const withoutManifest = modelCacheSpecifications(lockPath, {
      requireRerankerManifest: true,
    });
    assert.equal(withoutManifest.ok, false);
    assert.ok(withoutManifest.errors.some((error) => error.includes("reranker")));
    const manifest = { files };
    assert.equal(validateRerankerChecksumManifest(manifest).ok, true);
    assert.equal(
      validateRerankerChecksumManifest({ files: { "../x": { bytes: 1, sha256: "a".repeat(64) } } })
        .ok,
      false,
    );
    const result = modelCacheSpecifications(lockPath, {
      rerankerManifest: manifest,
      requireRerankerManifest: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.specs.length, 3);
    const missing = verifyModelCache(path.join(root, "cache"), {
      lockPath,
      rerankerManifest: manifest,
      requireRerankerManifest: true,
      requireEntries: true,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.missing.length, 3);
  });
});

void test("Ekspor cache build terikat provenance, digest target, dan pemeriksaan", () => {
  withTemp("ephemeral-build-cache-", (root) => {
    const cacheRoot = path.join(root, "cache");
    const quarantineRoot = path.join(root, "quarantine");
    const exportDir = path.join(quarantineRoot, "oci-export");
    writeFile(path.join(exportDir, "blobs", "sha256", "abc"), "layer");
    const metadataPath = path.join(quarantineRoot, "build.metadata.json");
    const provenance = {
      runId: "run-123",
      runAttempt: "2",
      sha: SHA_A,
      target: {
        id: "systems/platform/api/Dockerfile#final",
        dockerfile: "systems/platform/api/Dockerfile",
        target: "final",
        platform: "linux/amd64",
        slug: "platform-api",
      },
      imageTag: "gemastik-ci-platform-api:sha",
      imageDigest: IMAGE_DIGEST,
      cacheBackend: "server",
      cacheRef: "localhost:5000/gemastik-cache/platform-api",
    };
    writeBuildCacheMetadata({
      metadataPath,
      status: "success",
      provenance,
      exportDir,
    });
    const expected = {
      runId: "run-123",
      runAttempt: "2",
      sha: SHA_A,
      targetId: provenance.target.id,
      platform: "linux/amd64",
      imageDigest: IMAGE_DIGEST,
    };
    assert.throws(
      () =>
        publishBuildCache({
          cacheRoot,
          quarantineRoot,
          metadataPath,
          checksPassed: false,
          expected,
        }),
      CachePolicyError,
    );
    assert.throws(
      () =>
        publishBuildCache({
          cacheRoot,
          quarantineRoot,
          metadataPath,
          checksPassed: true,
          checks: [
            { name: "trivy", result: "failure" },
            { name: "e2e", result: "success" },
          ],
          expected,
        }),
      CachePolicyError,
    );
    assert.throws(
      () =>
        publishBuildCache({
          cacheRoot,
          quarantineRoot,
          metadataPath,
          checksPassed: true,
          expected: { ...expected, sha: SHA_B },
        }),
      CachePolicyError,
    );
    const manifest = publishBuildCache({
      cacheRoot,
      quarantineRoot,
      metadataPath,
      checksPassed: true,
      checks: [{ name: "trivy", result: "success" }],
      expected,
    });
    assert.equal(manifest.className, "oci");
    assert.ok(manifest.protectedBy.includes("ref:staging"));
    assert.ok(manifest.protectedBy.includes(`sha:${SHA_A}`));
    assert.equal(manifest.source.digest, contentDigest(collectFileEntries(exportDir)));
    writeFile(path.join(exportDir, "blobs", "sha256", "abc"), "layer-rusak");
    assert.throws(
      () =>
        publishBuildCache({
          cacheRoot,
          quarantineRoot,
          metadataPath,
          checksPassed: true,
          checks: [{ name: "trivy", result: "success" }],
          expected,
        }),
      CacheIntegrityError,
    );
    const forbidden = path.join(quarantineRoot, "forbidden");
    writeFile(path.join(forbidden, "tests", "secret.test.ts"), "data");
    assert.throws(
      () =>
        writeBuildCacheMetadata({
          metadataPath: path.join(quarantineRoot, "forbidden.json"),
          status: "success",
          provenance,
          exportDir: forbidden,
        }),
      CachePolicyError,
    );
    const secretExport = path.join(quarantineRoot, "secret");
    writeFile(path.join(secretExport, ".env"), "SECRET=1");
    assert.throws(
      () =>
        writeBuildCacheMetadata({
          metadataPath: path.join(quarantineRoot, "secret.json"),
          status: "success",
          provenance,
          exportDir: secretExport,
        }),
      CachePolicyError,
    );
  });
});

void test("Identitas run, inventaris, kunci host, dan provisioning dicatat sebelum dibuat", () => {
  withTemp("ephemeral-runtime-", (root) => {
    assert.equal(validateGitSha(SHA_A), SHA_A);
    assert.throws(() => validateGitSha("abc"));
    assert.throws(() => validateRunIdentity("run/1", 1));
    const identity = validateRunIdentity("run_42", 3);
    assert.equal(identity.runKey, "run_42-3");
    const seenDuringCreate: boolean[] = [];
    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    const started = startRun({
      stateRoot,
      workRoot,
      repoRoot: process.cwd(),
      runId: "run_42",
      runAttempt: 3,
      sha: SHA_A,
      backend: {
        provision(context) {
          seenDuringCreate.push(existsSync(context.inventoryFile));
          context.registerResource("container", "staging-container-1");
          const inventory = loadRunInventory(stateRoot, identity.runKey);
          assert.ok(inventory?.resources.some((item) => item.id === "staging-container-1"));
        },
      },
    });
    assert.deepEqual(seenDuringCreate, [true]);
    assert.equal(started.paths.runRoot, path.join(workRoot, "run_42-3"));
    assert.equal(
      readFileSync(path.join(started.environment.envFile), "utf8").includes("pf="),
      false,
    );
    assert.equal(existsSync(started.paths.aiPlaneHome), true);
    const inventory = loadRunInventory(stateRoot, identity.runKey);
    assert.ok(inventory);
    assert.equal(inventory.status, "ready");
    assert.equal(
      inventory.resources.some((item) => item.kind === "directory"),
      true,
    );
    heartbeatLease(started.inventoryFile, { ttlMs: 60_000 });
    heartbeatHostLock(started.hostLock, 60_000);
    assert.throws(() => acquireHostLock({ stateRoot, runKey: "run_lain-1" }));
    releaseHostLock(started.hostLock);
    const lock = acquireHostLock({ stateRoot, runKey: "run_lain-1" });
    releaseHostLock(lock);
    assert.equal(existsSync(started.overrides.overrideFiles["main"] ?? ""), true);
    assert.ok(
      readFileSync(started.overrides.overrideFiles["main"] ?? "", "utf8").includes(
        "staging-shared",
      ),
    );
    assert.ok(
      started.overrides.files.every((file) => !file.projectName.includes("gemastik_default")),
    );
  });
});

void test("Inventaris run menerima direktori VM penerima yang dibuat launcher", () => {
  withTemp("ephemeral-launcher-dir-", (root) => {
    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    const identity = validateRunIdentity("31", 1);
    const runRoot = path.join(workRoot, identity.runKey);
    const vmName = "gemastik-jit-31-1-abc";
    mkdirSync(path.join(runRoot, vmName), { recursive: true });
    assert.throws(
      () =>
        createRunInventory({
          stateRoot,
          workRoot,
          runId: "31",
          runAttempt: 1,
          sha: SHA_A,
        }),
      /tanpa inventaris bersih/,
    );
    const created = createRunInventory({
      stateRoot,
      workRoot,
      runId: "31",
      runAttempt: 1,
      sha: SHA_A,
      allowedExistingRunRootEntries: [vmName],
    });
    assert.equal(existsSync(created.inventoryFile), true);
    assert.equal(existsSync(path.join(runRoot, vmName)), true);
  });
});

void test("Host karantina memblokir provisioning baru", () => {
  withTemp("ephemeral-quarantine-", (root) => {
    const stateRoot = path.join(root, "state");
    quarantineHost({
      stateRoot,
      identity: validateRunIdentity("99", 1),
      sha: SHA_A,
      reason: "residu",
      residue: ["container:x"],
    });
    assert.equal(getHostQuarantine(stateRoot)?.reason, "residu");
    assert.throws(
      () =>
        startRun({
          stateRoot,
          workRoot: path.join(root, "runs"),
          runId: "100",
          runAttempt: 1,
          sha: SHA_B,
        }),
      /dikarantina/,
    );
  });
});

void test("Validasi Compose menolak socket host, mount terlarang, dan data produksi", () => {
  withTemp("ephemeral-compose-", (root) => {
    const runRoot = path.join(root, "run-root");
    const cacheRoot = path.join(root, "cache");
    mkdirSync(runRoot, { recursive: true });
    mkdirSync(cacheRoot, { recursive: true });
    const base = {
      name: "gemastik-run-1",
      services: {
        app: {
          image: "example:1",
          volumes: [
            {
              type: "bind",
              source: path.join(runRoot, "checkout"),
              target: "/app",
              read_only: true,
            },
            {
              type: "bind",
              source: path.join(cacheRoot, "models"),
              target: "/models",
              read_only: true,
            },
          ],
        },
      },
    };
    const valid = validateComposeConfig(base, {
      runRoot,
      approvedReadOnlyCacheRoots: [cacheRoot],
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.bindMounts.length, 2);
    const dockerSock = validateComposeConfig(
      {
        services: {
          app: {
            volumes: [
              { type: "bind", source: "/var/run/docker.sock", target: "/var/run/docker.sock" },
            ],
          },
        },
      },
      { runRoot, approvedReadOnlyCacheRoots: [cacheRoot] },
    );
    assert.equal(dockerSock.ok, false);
    const outside = validateComposeConfig(
      {
        services: {
          app: {
            volumes: [{ type: "bind", source: "/etc/passwd", target: "/etc/passwd" }],
          },
        },
      },
      { runRoot, approvedReadOnlyCacheRoots: [cacheRoot] },
    );
    assert.equal(outside.ok, false);
    const writableCache = validateComposeConfig(
      {
        services: {
          app: {
            volumes: [
              {
                type: "bind",
                source: path.join(cacheRoot, "models"),
                target: "/models",
                read_only: false,
              },
            ],
          },
        },
      },
      { runRoot, approvedReadOnlyCacheRoots: [cacheRoot] },
    );
    assert.equal(writableCache.ok, false);
    const privileged = validateComposeConfig(
      { services: { app: { privileged: true } } },
      { runRoot, approvedReadOnlyCacheRoots: [cacheRoot] },
    );
    assert.equal(privileged.ok, false);
    const hostNet = validateComposeConfig(
      { services: { app: { network_mode: "host" } } },
      { runRoot, approvedReadOnlyCacheRoots: [cacheRoot] },
    );
    assert.equal(hostNet.ok, false);
    const extraNetwork = validateComposeConfig(
      { services: { app: { networks: { default: null, "staging-shared": null } } } },
      { runRoot, approvedReadOnlyCacheRoots: [cacheRoot] },
    );
    assert.equal(extraNetwork.ok, false);
    assert.ok(extraNetwork.errors.some((entry) => /staging-shared/.test(entry)));
    const prodData = validateComposeConfig(
      {
        services: {
          app: {
            volumes: [
              {
                type: "bind",
                source: "/mnt/model-storage/prod-model",
                target: "/models",
                read_only: true,
              },
            ],
          },
        },
      },
      { runRoot, approvedReadOnlyCacheRoots: [] },
    );
    assert.equal(prodData.ok, false);
    const external = validateComposeConfig(
      { services: { app: {} }, networks: { prod: { external: true } } },
      { runRoot, approvedReadOnlyCacheRoots: [cacheRoot] },
    );
    assert.equal(external.ok, false);
  });
});

void test("Override staging memakai nama unik dan lingkungan sintetis", () => {
  withTemp("ephemeral-overrides-", (root) => {
    const identity = validateRunIdentity("777", 2);
    const paths = deriveRunPaths({
      stateRoot: path.join(root, "state"),
      workRoot: path.join(root, "runs"),
      identity,
    });
    mkdirSync(paths.configDir, { recursive: true });
    const environment = buildStagingEnvironment({
      identity,
      paths,
      sha: SHA_A,
      cacheRoot: path.join(root, "cache"),
    });
    assert.ok(environment.secrets.postgresPassword.length >= 32);
    assert.notEqual(environment.secrets.postgresPassword, "govagent");
    assert.equal(Buffer.from(environment.secrets.lightragSigningSecret, "base64").length, 32);
    assert.equal(
      Buffer.from(environment.secrets.lightragSigningSecret, "base64").toString("base64"),
      environment.secrets.lightragSigningSecret,
    );
    assert.equal(
      environment.env["AI_PLANE_SERVICE_TOKEN"],
      environment.secrets.lightragServiceToken,
    );
    assert.equal(
      environment.env["AI_PLANE_SIGNING_SECRET"],
      environment.secrets.lightragSigningSecret,
    );
    assert.equal(environment.env["AI_PLANE_OLLAMA_URL"], "http://host.docker.internal:11434");
    assert.equal(environment.env["OLLAMA_BASE_URL"], "http://host.docker.internal:11434");
    assert.equal(environment.env["STAGING_OLLAMA_MODE"], "host");
    assert.equal(environment.env["STAGING_OLLAMA_TAGS_URL"], "http://127.0.0.1:11434/api/tags");
    assert.equal(environment.env["LIGHTRAG_POSTGRES_USER"], "lightrag");
    assert.equal(environment.env["LIGHTRAG_POSTGRES_DB"], "lightrag");
    assert.ok(environment.secrets.lightragPostgresPassword.length >= 32);
    assert.notEqual(
      environment.secrets.lightragPostgresPassword,
      environment.secrets.postgresPassword,
    );
    assert.equal(environment.env["OLLAMA_HOST_PORT"], undefined);
    assert.equal(environment.env["OLLAMA_IMAGE"], undefined);
    assert.equal(environment.env["NODE_ENV"], "development");
    assert.equal(environment.env["ENVIRONMENT"], "test");
    assert.equal(environment.env["PLATFORM_MCP_AGGREGATE_DEV"], "true");
    assert.equal(environment.env["GOV_AGENT_FORM_AI_ENABLED"], "false");
    assert.ok((environment.env["DUKCAPIL_DATABASE_URL"] ?? "").startsWith("sqlite:////data/"));
    assert.ok((environment.env["DPMPTSP_DATABASE_URL"] ?? "").startsWith("sqlite:////data/"));
    assert.equal(environment.databaseNames.platform.includes("777-2"), true);
    const overrides = generateStagingOverrides({
      repoRoot: process.cwd(),
      paths,
      identity,
      environment,
      hostIp: "192.0.2.10",
    });
    assert.equal(overrides.files.length, 1);
    const main = readFileSync(overrides.overrideFiles["main"] ?? "", "utf8");
    assert.ok(main.includes("gemastik.ephemeral.run: 777-2"));
    assert.ok(main.includes("networks: !override"));
    assert.ok(main.includes("- staging-shared"));
    assert.ok(main.includes("NODE_ENV: development"));
    assert.ok(main.includes('PLATFORM_MCP_AGGREGATE_DEV: "true"'));
    assert.ok(main.includes('  lightrag-postgres:\n    restart: "no"'));
    assert.ok(main.includes('    user: "0:0"'));
    assert.ok(main.includes("POSTGRES_HOST: lightrag-postgres"));
    assert.ok(main.includes("${LIGHTRAG_POSTGRES_PASSWORD:?LIGHTRAG_POSTGRES_PASSWORD wajib}"));
    assert.ok(
      main.includes("POSTGRES_DATABASE: ${LIGHTRAG_POSTGRES_DB:?LIGHTRAG_POSTGRES_DB wajib}"),
    );
    assert.equal(main.match(/ALLOW_LOCAL_WEBHOOKS: "true"/g)?.length, 2);
    assert.equal(main.match(/psql -h 127\.0\.0\.1 -p 5432/g)?.length, 4);
    assert.ok(main.includes("tmpfs: !override"));
    assert.ok(main.includes("/usr/src/app/systems/platform/web/.next/cache:size=128m,mode=1777"));
    assert.ok(main.includes("extra_hosts: !override"));
    assert.ok(main.includes('- "host.docker.internal:192.0.2.10"'));
    assert.ok(!main.includes("extra_hosts: !reset []"));
    assert.ok(main.includes("ports: !override"));
    assert.ok(main.includes("127.0.0.1:${PLATFORM_API_PORT:?"));
    assert.ok(main.includes("127.0.0.1:${DUKCAPIL_MCP_PORT:?"));
    assert.ok(!main.includes("OLLAMA_HOST_PORT"));
    assert.ok(!main.includes("runtime: nvidia"));
    assert.ok(!main.includes("\n  ollama:\n"));
    assert.ok(!main.includes("gemastik_default"));
    const productionFirecrawlCompose = readFileSync(
      path.join(process.cwd(), "systems/ai-plane/compose.firecrawl.yml"),
      "utf8",
    );
    assert.ok(!productionFirecrawlCompose.includes("ALLOW_LOCAL_WEBHOOKS"));
    assert.ok(!productionFirecrawlCompose.includes("staging-controlled-page"));
    const rootCompose = readFileSync(path.join(paths.configDir, "compose-root.yml"), "utf8");
    assert.ok(rootCompose.includes("gemastik-777-2"));
    assert.ok(rootCompose.includes("gemastik-777-2-default"));
    assert.ok(rootCompose.includes("gemastik-777-2-shared"));
    const mapped = generateStagingOverrides({
      repoRoot: process.cwd(),
      paths,
      identity,
      environment,
      hostIp: "192.0.2.10",
      imageMap: { "platform-api": "gemastik-ci-platform-api:lama" },
      serviceImages: {
        "platform-api": "gemastik-ci-platform-api:777-2-abc",
        "ppid-api": "gemastik-ci-ppid-api:777-2-def",
      },
    });
    const mainMapped = readFileSync(mapped.overrideFiles["main"] ?? "", "utf8");
    assert.ok(mainMapped.includes('image: "gemastik-ci-platform-api:777-2-abc"'));
    assert.ok(mainMapped.includes('image: "gemastik-ci-ppid-api:777-2-def"'));
    assert.ok(mainMapped.includes("pull_policy: never"));
    assert.ok(mainMapped.includes("build: !reset null"));
    assert.ok(!mainMapped.includes("\n  ollama:\n"));
    assert.ok(!mainMapped.includes("OLLAMA_IMAGE"));
    assert.ok(!mainMapped.includes("MODEL_CACHE_ROOT}:/models:ro"));
    const plan: unknown = JSON.parse(
      readFileSync(path.join(paths.configDir, "compose-plan.json"), "utf8"),
    );
    assert.ok(isRecord(plan));
    const components = plan["components"];
    assert.ok(Array.isArray(components));
    assert.equal(components.length, 1);
    const mainPlan = components.find(
      (entry: unknown): entry is Record<string, unknown> =>
        isRecord(entry) && entry["component"] === "main",
    );
    assert.ok(mainPlan);
    const mainServices = mainPlan["services"];
    assert.ok(Array.isArray(mainServices));
    assert.ok(mainServices.includes("platform-api"));
    assert.ok(mainServices.includes("ppid-api"));
    assert.ok(!mainServices.includes("ollama"));
  });
});

void test("Cache model staging dipetakan ke AI_PLANE_HOME/data/models secara aman", () => {
  withTemp("ephemeral-model-link-", (root) => {
    const aiPlaneHome = path.join(root, "runs", "900-1", "ai-plane-home");
    const modelCacheRoot = path.join(root, "cache", "entries", "models");
    mkdirSync(modelCacheRoot, { recursive: true });
    linkStagingModelCache({ aiPlaneHome, modelCacheRoot });
    const link = path.join(aiPlaneHome, "data", "models");
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(readlinkSync(link), modelCacheRoot);
    linkStagingModelCache({ aiPlaneHome, modelCacheRoot });
    assert.equal(readlinkSync(link), modelCacheRoot);
    const replacement = path.join(root, "cache-lain");
    mkdirSync(replacement, { recursive: true });
    assert.throws(() => {
      linkStagingModelCache({
        aiPlaneHome,
        modelCacheRoot: replacement,
      });
    }, /tidak menunjuk cache yang benar/);
    const plain = path.join(root, "runs", "901-1", "ai-plane-home");
    mkdirSync(path.join(plain, "data", "models"), { recursive: true });
    assert.throws(() => {
      linkStagingModelCache({ aiPlaneHome: plain, modelCacheRoot });
    }, /harus berupa symlink/);
    const missing = path.join(root, "runs", "902-1", "ai-plane-home");
    assert.throws(() => {
      linkStagingModelCache({
        aiPlaneHome: missing,
        modelCacheRoot: path.join(root, "cache", "tidak-ada"),
      });
    }, /Cache model tidak ditemukan/);
    assert.throws(() => {
      linkStagingModelCache({ aiPlaneHome: aiPlaneHome, modelCacheRoot: "relatif" });
    }, /path absolut/);
  });
});

void test("Port loopback staging dialokasikan unik per run", async () => {
  const ports = await allocateStagingLoopbackPorts();
  const values = Object.values(ports);
  assert.equal(values.length, 13);
  assert.equal(new Set(values).size, values.length);
  for (const port of values) {
    assert.equal(Number.isInteger(port) && port > 0 && port <= 65535, true);
  }
  assert.equal("ollama" in ports, false);
  assert.equal("platform-api" in ports, true);
});

void test("Cache Playwright staging dipetakan ke cache bersama secara aman", () => {
  withTemp("ephemeral-playwright-link-", (root) => {
    const playwrightCacheDir = path.join(root, "runs", "904-1", "cache", "playwright");
    const sharedCacheDir = path.join(root, "cache", "entries", "playwright");
    mkdirSync(playwrightCacheDir, { recursive: true });
    mkdirSync(sharedCacheDir, { recursive: true });
    linkStagingPlaywrightCache({ playwrightCacheDir, sharedCacheDir });
    assert.equal(lstatSync(playwrightCacheDir).isSymbolicLink(), true);
    assert.equal(readlinkSync(playwrightCacheDir), sharedCacheDir);
    linkStagingPlaywrightCache({ playwrightCacheDir, sharedCacheDir });
    const nonEmpty = path.join(root, "runs", "905-1", "cache", "playwright");
    mkdirSync(nonEmpty, { recursive: true });
    writeFileSync(path.join(nonEmpty, "keep"), "data");
    assert.throws(() => {
      linkStagingPlaywrightCache({ playwrightCacheDir: nonEmpty, sharedCacheDir });
    }, /harus berupa symlink/);
    const missing = path.join(root, "runs", "906-1", "cache", "playwright");
    assert.throws(() => {
      linkStagingPlaywrightCache({
        playwrightCacheDir: missing,
        sharedCacheDir: path.join(root, "cache", "tidak-ada"),
      });
    }, /Cache Playwright tidak ditemukan/);
  });
});

void test("Cleanup adapter memakai hook VM/JIT dan menolak menghapus path terlindungi", () => {
  withTemp("ephemeral-cleanup-hooks-", (root) => {
    const calls: string[] = [];
    const adapter = createDockerCleanupAdapter({
      removeVm: (name) => {
        calls.push(`vm:${name}`);
        return true;
      },
      removeJitRunner: (id) => {
        calls.push(`jit:${id}`);
        return true;
      },
      resourceExists: (kind) => kind === "vm",
    });
    assert.equal(adapter.removeVm?.("vm-1"), true);
    assert.equal(adapter.removeJitRunner?.("77"), true);
    assert.deepEqual(calls, ["vm:vm-1", "jit:77"]);
    assert.equal(adapter.resourceExists?.("vm", "vm-1"), true);
    assert.equal(createDockerCleanupAdapter().removeVm?.("vm-1"), false);
    assert.equal(createDockerCleanupAdapter().removeJitRunner?.("77"), false);
    const imageCalls: string[] = [];
    const imageAdapter = createDockerCleanupAdapter({
      runner: {
        run(command, args) {
          imageCalls.push(`${command} ${args.join(" ")}`);
          if (args[0] === "images") {
            return {
              status: 0,
              stdout: [
                `gemastik-ci-platform-api:501-1-${"a".repeat(40)}`,
                "postgres:17-alpine",
                `gemastik-ci-platform-api:lain-1-${"b".repeat(40)}`,
              ].join("\n"),
              stderr: "",
            };
          }
          if (args[0] === "image" && args[1] === "rm") {
            return { status: 0, stdout: "Deleted", stderr: "" };
          }
          return { status: 1, stdout: "", stderr: "tidak diharapkan" };
        },
      },
    });
    const imageCleanup = imageAdapter.removeRunImages?.("501-1");
    assert.ok(imageCleanup);
    assert.deepEqual(imageCleanup.removed, [`gemastik-ci-platform-api:501-1-${"a".repeat(40)}`]);
    assert.deepEqual(imageCleanup.residue, []);
    assert.equal(
      imageCalls.some((entry) => entry.includes("postgres:17-alpine")),
      false,
    );

    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    const started = startRun({
      stateRoot,
      workRoot,
      runId: "501",
      runAttempt: 1,
      sha: SHA_A,
    });
    const protectedDir = path.join(started.paths.runRoot, "trusted-cache");
    mkdirSync(protectedDir, { recursive: true });
    writeFileSync(path.join(protectedDir, "keep"), "trusted");
    const inventory = loadRunInventory(stateRoot, started.identity.runKey);
    assert.ok(inventory);
    const cleanup = cleanupInventoryResources({
      inventory,
      adapter,
      protectedPaths: [protectedDir],
    });
    assert.equal(cleanup.ok, false);
    assert.equal(readFileSync(path.join(protectedDir, "keep"), "utf8"), "trusted");
    releaseHostLock(started.hostLock);
  });
});

void test("Preflight GPU menunggu terbatas dan memverifikasi identitas", () => {
  const output = [
    "0, GPU-aaaa, NVIDIA GeForce RTX 3090, 24576, 1000, 23576",
    "1, GPU-bbbb, NVIDIA GeForce RTX 3090, 24576, 20000, 4576",
  ].join("\n");
  const parsed = parseNvidiaSmiOutput(output);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[1]?.memoryFreeMiB, 4576);
  let calls = 0;
  const busy = waitForGpuAvailability({
    requiredDeviceIds: ["1"],
    minFreeMemoryMiB: 8192,
    waitTimeoutMs: 100,
    pollIntervalMs: 50,
    probe: () => {
      calls += 1;
      return output;
    },
    sleep: () => undefined,
    now: (() => {
      let now = 0;
      return () => {
        const current = now;
        now += 60;
        return current;
      };
    })(),
  });
  assert.equal(busy.ok, false);
  assert.match(busy.reason ?? "", /sibuk/);
  assert.ok(calls >= 2);
  const ok = waitForGpuAvailability({
    requiredDeviceIds: ["0"],
    minFreeMemoryMiB: 8192,
    probe: () => output,
    sleep: () => undefined,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.selected[0]?.uuid, "GPU-aaaa");
  const firstGpu = parsed[0];
  assert.ok(firstGpu);
  const mismatch = verifyGpuIdentity([firstGpu], [{ ...firstGpu, uuid: "GPU-zzzz" }]);
  assert.equal(mismatch.ok, false);
  assert.throws(() =>
    waitForGpuAvailability({
      requiredDeviceIds: ["all"],
      minFreeMemoryMiB: 1024,
      probe: () => output,
    }),
  );
});

void test("Hook cleanup rootless berjalan setelah resource Docker dan gagal tertutup", () => {
  withTemp("ephemeral-rootless-hook-", (root) => {
    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    const order: string[] = [];
    const started = startRun({
      stateRoot,
      workRoot,
      runId: "501",
      runAttempt: 1,
      sha: SHA_A,
      backend: {
        provision(context) {
          context.registerResource("composeProject", "gemastik-501-1");
        },
      },
    });
    const inventory = loadRunInventory(stateRoot, started.identity.runKey);
    assert.ok(inventory);
    const cleanup = cleanupInventoryResources({
      inventory,
      protectedPaths: [],
      adapter: {
        removeComposeProject: () => {
          order.push("compose");
          return true;
        },
        resourceExists: () => false,
        listRunResources: () => [],
        prepareRunRootDeletion: () => {
          order.push("hook");
        },
      },
    });
    assert.equal(cleanup.ok, true);
    assert.deepEqual(order, ["compose", "hook"]);
    assert.equal(existsSync(started.paths.runRoot), false);
    releaseHostLock(started.hostLock);
  });
  withTemp("ephemeral-rootless-hook-fail-", (root) => {
    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    const started = startRun({
      stateRoot,
      workRoot,
      runId: "502",
      runAttempt: 1,
      sha: SHA_A,
      backend: { provision() {} },
    });
    const inventory = loadRunInventory(stateRoot, started.identity.runKey);
    assert.ok(inventory);
    const cleanup = cleanupInventoryResources({
      inventory,
      protectedPaths: [],
      adapter: {
        resourceExists: () => false,
        listRunResources: () => [],
        prepareRunRootDeletion: () => {
          throw new Error("helper gagal");
        },
      },
    });
    assert.equal(cleanup.ok, false);
    assert.ok(cleanup.residue.some((entry) => entry.startsWith("rootless-bind:")));
    assert.equal(existsSync(started.paths.runRoot), true);
    releaseHostLock(started.hostLock);
  });
});

void test("Cleanup idempoten menghapus hanya resource run, menjaga path terlindungi, dan menandatangani bukti", () => {
  withTemp("ephemeral-cleanup-", (root) => {
    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    const protectedPath = path.join(root, "protected-cache");
    mkdirSync(protectedPath, { recursive: true });
    writeFile(path.join(protectedPath, "keep"), "trusted");
    const removed: string[] = [];
    const started = startRun({
      stateRoot,
      workRoot,
      runId: "500",
      runAttempt: 1,
      sha: SHA_A,
      backend: {
        provision(context) {
          context.registerResource("container", "container-run-500");
          context.registerResource("network", "network-run-500");
        },
      },
    });
    writeFile(path.join(started.paths.workDir, "artifact.txt"), "data");
    const inventory = loadRunInventory(stateRoot, started.identity.runKey);
    assert.ok(inventory);
    const adapter = {
      removeContainer: (name: string) => {
        removed.push(`container:${name}`);
        return true;
      },
      removeNetwork: (name: string) => {
        removed.push(`network:${name}`);
        return true;
      },
      resourceExists: () => false,
      listRunResources: () => [],
    };
    const first = cleanupInventoryResources({
      inventory,
      adapter,
      protectedPaths: [protectedPath],
    });
    assert.equal(first.ok, true);
    assert.equal(existsSync(started.paths.runRoot), false);
    assert.equal(readFileSync(path.join(protectedPath, "keep"), "utf8"), "trusted");
    assert.ok(removed.includes("container:container-run-500"));
    const second = cleanupInventoryResources({
      inventory,
      adapter,
      protectedPaths: [protectedPath],
    });
    assert.equal(second.ok, true);
    assert.equal(existsSync(started.paths.runRoot), false);
    releaseHostLock(started.hostLock);
    const finalized = finalizeRun({
      stateRoot,
      runKey: started.identity.runKey,
      signingKey: "kunci-rahasia-uji",
      adapter,
      protectedPaths: [protectedPath],
    });
    assert.equal(finalized.cleanup.ok, true);
    assert.equal(finalized.evidence.ok, true);
    assert.equal(
      verifyCleanupEvidence(finalized.evidence, "kunci-rahasia-uji", {
        runId: "500",
        runAttempt: "1",
        sha: SHA_A,
      }).ok,
      true,
    );
    assert.equal(
      verifyCleanupEvidence(finalized.evidence, "kunci-salah", {
        runId: "500",
        runAttempt: "1",
        sha: SHA_A,
      }).ok,
      false,
    );
    assert.equal(
      verifyCleanupEvidence(finalized.evidence, "kunci-rahasia-uji", {
        runId: "500",
        runAttempt: "1",
        sha: SHA_B,
      }).ok,
      false,
    );
    const payload = {
      schemaVersion: 1 as const,
      runId: "500",
      runAttempt: "1",
      runKey: "500-1",
      sha: SHA_A,
      cleanupAttempt: 2,
      cleanedAt: new Date().toISOString(),
      ok: true,
      residue: [],
      protectedIntact: true,
      inventoryDigest: finalized.evidence.inventoryDigest,
      removedCount: 0,
    };
    writeFile(
      path.join(stateRoot, "evidence", "500-1.json"),
      JSON.stringify(signCleanupEvidence(payload, "kunci-rahasia-uji")),
    );
    const gate = verifyPromotionGate({
      stateRoot,
      runId: "500",
      runAttempt: "1",
      sha: SHA_A,
      signingKey: "kunci-rahasia-uji",
      checks: [{ name: "trivy", result: "success" }],
    });
    assert.equal(gate.ok, false);
    assert.ok(gate.errors.some((error) => error.includes("percobaan ulang")));
  });
});

void test("Watchdog membersihkan lease kedaluwarsa dan direktori yatim", () => {
  withTemp("ephemeral-watchdog-", (root) => {
    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    let current = new Date("2026-01-01T00:00:00Z");
    const started = startRun({
      stateRoot,
      workRoot,
      runId: "600",
      runAttempt: 1,
      sha: SHA_A,
      now: () => current,
      ttlMs: 1000,
    });
    releaseHostLock(started.hostLock);
    const orphan = path.join(workRoot, "orphan-1-1");
    writeFile(
      path.join(orphan, ".ephemeral-run.json"),
      JSON.stringify({ schemaVersion: 1, runKey: "orphan-1-1", marker: "ephemeral-staging-run" }),
    );
    current = new Date("2026-01-01T01:00:00Z");
    const report = runWatchdog({
      stateRoot,
      workRoot,
      signingKey: "watchdog-key",
      now: () => current,
    });
    assert.equal(report.expired.includes("600-1"), true);
    assert.equal(report.cleaned.includes("600-1"), true);
    assert.equal(report.orphanDirectoriesRemoved.length, 1);
    assert.equal(existsSync(started.paths.runRoot), false);
    assert.equal(existsSync(orphan), false);
    const evidence = verifyCleanupEvidence(
      JSON.parse(readFileSync(path.join(stateRoot, "evidence", "600-1.json"), "utf8")),
      "watchdog-key",
      { runId: "600", runAttempt: "1", sha: SHA_A },
    );
    assert.equal(evidence.ok, true);
  });
});

void test("Supervisor selalu finalisasi saat job gagal dan hanya izinkan promosi bila semua sukses", () => {
  withTemp("ephemeral-supervisor-", (root) => {
    const stateRoot = path.join(root, "state");
    const workRoot = path.join(root, "runs");
    const common = {
      stateRoot,
      workRoot,
      repoRoot: process.cwd(),
      signingKey: "supervisor-key",
      runAttempt: 1,
      sha: SHA_A,
      backend: {
        provision: () => undefined,
      },
      cleanupAdapter: {
        removeContainer: () => true,
        removeNetwork: () => true,
        resourceExists: () => false,
        listRunResources: () => [],
      },
    };
    const failed = runSupervisedJob({
      ...common,
      runId: "700",
      execute: () => {
        throw new Error("e2e gagal");
      },
    });
    assert.equal(failed.promotionAllowed, false);
    assert.equal(failed.cleanup.ok, true);
    assert.equal(failed.evidence.ok, true);
    assert.equal(existsSync(path.join(workRoot, "700-1")), false);
    const gate = verifyPromotionGate({
      stateRoot,
      runId: "700",
      runAttempt: "1",
      sha: SHA_A,
      signingKey: "supervisor-key",
      checks: [{ name: "e2e", result: "success" }],
    });
    assert.equal(gate.ok, true);
    assert.equal(
      verifyPromotionGate({
        stateRoot,
        runId: "700",
        runAttempt: "1",
        sha: SHA_A,
        signingKey: "supervisor-key",
        checks: [{ name: "e2e", result: "failure" }],
      }).ok,
      false,
    );
    const ok = runSupervisedJob({
      ...common,
      runId: "701",
      execute: () => ({
        checks: [
          { name: "build", result: "success" },
          { name: "trivy", result: "success" },
        ],
      }),
    });
    assert.equal(ok.promotionAllowed, true);
    assert.equal(ok.cleanup.ok, true);
    assert.throws(() =>
      approveBuildCachePublication({
        cacheRoot: path.join(root, "cache"),
        quarantineRoot: path.join(root, "quarantine"),
        metadataPath: path.join(root, "metadata.json"),
        checksPassed: false,
        expected: {
          runId: "701",
          runAttempt: "1",
          sha: SHA_A,
          targetId: "dockerfile#final",
          platform: "linux/amd64",
          imageDigest: IMAGE_DIGEST,
        },
      }),
    );
  });
});

void test("Diagnostik disanitasi dari rahasia, token, dan cookie", () => {
  const text = [
    "password=rahasia123",
    "Authorization: Bearer tok-abc",
    "Cookie: session=abc; lain=def",
    "postgres://user:pass@db.internal/app",
    ["token ", "ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].join(""),
    "nilai khusus SUPER-SECRET",
    ["-----BEGIN ", "PRIVATE KEY", "-----", "abcd", "-----END ", "PRIVATE KEY", "-----"].join("\n"),
  ].join("\n");
  const clean = sanitizeDiagnosticText(text, { secrets: ["SUPER-SECRET"] });
  assert.equal(clean.includes("rahasia123"), false);
  assert.equal(clean.includes("tok-abc"), false);
  assert.equal(clean.includes("session=abc"), false);
  assert.equal(clean.includes("user:pass"), false);
  assert.equal(clean.includes("ghp_abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(clean.includes("SUPER-SECRET"), false);
  assert.equal(clean.includes("BEGIN PRIVATE KEY"), false);
  assert.ok(clean.includes("[REDACTED]"));
  withTemp("ephemeral-diagnostic-", (root) => {
    const logFile = writeSanitizedDiagnostic({
      directory: root,
      name: "job log",
      content: text,
      secrets: ["SUPER-SECRET"],
    });
    const stored = readFileSync(logFile, "utf8");
    assert.equal(stored.includes("SUPER-SECRET"), false);
    assert.equal(stored.includes("rahasia123"), false);
    const long = `AWAL-${"x".repeat(10_000)}-AKHIR`;
    const shortened = sanitizeDiagnosticText(long, { maxLength: 4_000 });
    assert.ok(shortened.includes("AWAL-"));
    assert.ok(shortened.includes("-AKHIR"));
    assert.ok(shortened.length <= 4_000);
  });
});

void test("Preflight supervisor memeriksa karantina host dan kapasitas", () => {
  withTemp("ephemeral-preflight-", (root) => {
    const cacheRoot = path.join(root, "cache");
    mkdirSync(cacheRoot, { recursive: true });
    const stateRoot = path.join(root, "state");
    const ok = supervisorPreflight({
      cacheRoot,
      modelStorageRoot: root,
      stateRoot,
      probe: () => ({ freeBytes: 200 * 1024 ** 3, totalBytes: 300 * 1024 ** 3, path: root }),
    });
    assert.equal(ok.ok, true);
    quarantineHost({
      stateRoot,
      identity: validateRunIdentity("800", 1),
      sha: SHA_A,
      reason: "residu uji",
    });
    const blocked = supervisorPreflight({
      cacheRoot,
      modelStorageRoot: root,
      stateRoot,
      probe: () => ({ freeBytes: 200 * 1024 ** 3, totalBytes: 300 * 1024 ** 3, path: root }),
    });
    assert.equal(blocked.ok, false);
  });
});

interface AssignmentFixture {
  receiver: JitReceiverVmSpec;
  gpu: GpuRuntimeSpec;
  payload: RunnerProvisioningPayload;
  expectation: AssignmentExpectation;
  run: Record<string, unknown>;
  job: Record<string, unknown>;
}

function assignmentFixture(runId = "900", runAttempt = "2"): AssignmentFixture {
  const receiver = buildJitReceiverVmSpec({
    runId,
    runAttempt,
    nonce: "receiver1234",
  });
  const gpu = buildGpuRuntimeSpec({
    runId,
    runAttempt,
    nonce: "gpu12345678",
    gpuDevices: ["1"],
  });
  const now = new Date();
  const runnerName = `gemastik-ephemeral-${runId}-${runAttempt}-receiver1234`;
  const payload: RunnerProvisioningPayload = {
    schemaVersion: 1,
    repositoryId: 123,
    repositoryFullName: "gemastik2026/gemastik",
    workflowPath: ".github/workflows/ephemeral-staging.yml",
    event: "schedule",
    ref: "refs/heads/main",
    mainSha: SHA_A,
    candidateSha: SHA_B,
    runId,
    runAttempt,
    runKey: `${runId}-${runAttempt}`,
    jobName: "staging",
    runnerId: 77,
    runnerName,
    runnerLabel: receiver.runnerLabel,
    labels: ["self-hosted", "linux", "x64", receiver.runnerLabel],
    receiverVmName: receiver.vmName,
    receiverVmId: "vm-abc",
    correlationId: `corr-${runId}-${runAttempt}`,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 600_000).toISOString(),
  };
  const run: Record<string, unknown> = {
    id: Number(runId),
    run_attempt: Number(runAttempt),
    repository: { id: 123, full_name: "gemastik2026/gemastik" },
    head_repository: { id: 123, full_name: "gemastik2026/gemastik" },
    path: payload.workflowPath,
    event: "schedule",
    head_branch: "main",
    head_sha: SHA_A,
    status: "in_progress",
    display_title: `Nightly (${payload.correlationId ?? ""})`,
    name: "Nightly",
  };
  const job: Record<string, unknown> = {
    id: 5001,
    run_id: Number(runId),
    run_attempt: Number(runAttempt),
    name: "staging",
    status: "in_progress",
    conclusion: null,
    runner_id: 77,
    runner_name: runnerName,
    labels: [...payload.labels],
    head_sha: SHA_A,
  };
  return { receiver, gpu, payload, expectation: expectationFromProvisioning(payload), run, job };
}

function assignmentFetch(options: {
  expected: AssignmentExpectation;
  run?: Record<string, unknown>;
  jobs?: Record<string, unknown>[];
  token?: string;
}): typeof fetch {
  const token = options.token ?? "read-token";
  const fixture = assignmentFixture(options.expected.runId, options.expected.runAttempt);
  const run = options.run ?? fixture.run;
  const jobs = options.jobs ?? [fixture.job];
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${token}`);
    if (url.includes("/jobs?")) {
      return Promise.resolve(
        new Response(JSON.stringify({ total_count: jobs.length, jobs }), { status: 200 }),
      );
    }
    if (
      url.includes(
        `/actions/runs/${options.expected.runId}/attempts/${options.expected.runAttempt}`,
      )
    ) {
      return Promise.resolve(new Response(JSON.stringify(run), { status: 200 }));
    }
    return Promise.resolve(new Response("tidak ditemukan", { status: 404 }));
  };
}

function makeController(
  receiver: JitReceiverVmSpec,
  hooks: {
    observed?: () => unknown;
    failDestroy?: boolean;
    removeJit?: boolean;
  } = {},
): RunnerVmController & {
  creates: number;
  destroys: number;
  deliveries: number;
  removedJits: number;
} {
  const state = {
    creates: 0,
    destroys: 0,
    deliveries: 0,
    removedJits: 0,
  };
  return {
    get creates() {
      return state.creates;
    },
    get destroys() {
      return state.destroys;
    },
    get deliveries() {
      return state.deliveries;
    },
    get removedJits() {
      return state.removedJits;
    },
    provisionReceiverVm(spec: JitReceiverVmSpec): ReceiverVmHandle {
      state.creates += 1;
      return {
        vmName: spec.vmName,
        vmId: "vm-abc",
        runnerLabel: spec.runnerLabel,
        nonce: spec.nonce,
      };
    },
    observeReceiverVm(): unknown {
      return hooks.observed ? hooks.observed() : receiver;
    },
    deliverJitConfigOnce(_handle: ReceiverVmHandle, encoded: string): void {
      state.deliveries += 1;
      assert.equal(encoded, "encoded-jit-config");
    },
    destroyReceiverVm(): { ok: boolean; errors: string[] } {
      state.destroys += 1;
      return hooks.failDestroy
        ? { ok: false, errors: ["gagal memusnahkan VM"] }
        : { ok: true, errors: [] };
    },
    removeJitRegistration(): { ok: boolean; errors: string[] } {
      state.removedJits += 1;
      return hooks.removeJit === false
        ? { ok: false, errors: ["registrasi tersisa"] }
        : { ok: true, errors: [] };
    },
  };
}

function baseCleanupAdapter(): CleanupAdapter {
  return {
    removeComposeProject: () => true,
    removeContainer: () => true,
    removeBuilder: () => true,
    removeImage: () => true,
    removeNetwork: () => true,
    removeVolume: () => true,
    resourceExists: () => false,
    listRunResources: () => [],
  };
}

function gpuProbe(): string {
  return "1, GPU-bbbb, NVIDIA GeForce RTX 3090, 24576, 0, 24576";
}

function makeIsolatedOptions(
  root: string,
  overrides: Partial<Parameters<typeof runIsolatedSupervisedJob>[0]> = {},
): Parameters<typeof runIsolatedSupervisedJob>[0] {
  const runId = typeof overrides.runId === "string" ? overrides.runId : "901";
  const runAttempt = String(overrides.runAttempt ?? "2");
  const fixture = assignmentFixture(runId, runAttempt);
  const options: Parameters<typeof runIsolatedSupervisedJob>[0] = {
    stateRoot: path.join(root, "state"),
    workRoot: path.join(root, "runs"),
    repoRoot: process.cwd(),
    signingKey: "supervisor-key",
    runId,
    runAttempt,
    sha: SHA_B,
    baseSha: SHA_A,
    receiverVm: fixture.receiver,
    gpuRuntime: fixture.gpu,
    controller: makeController(fixture.receiver),
    encodedJitConfig: "encoded-jit-config",
    expectedJobName: "staging",
    workflowPath: fixture.payload.workflowPath,
    event: "schedule",
    ref: "refs/heads/main",
    repositoryId: 123,
    repositoryFullName: "gemastik2026/gemastik",
    ...(fixture.payload.correlationId ? { correlationId: fixture.payload.correlationId } : {}),
    runnerId: 77,
    runnerName: fixture.payload.runnerName,
    runnerLabel: fixture.payload.runnerLabel,
    labels: [...fixture.payload.labels],
    assignment: {
      token: "read-token",
      fetchImpl: assignmentFetch({ expected: fixture.expectation }),
      timeoutMs: 1000,
      pollIntervalMs: 1,
      sleep: () => Promise.resolve(),
    },
    gpu: {
      requiredDeviceIds: ["1"],
      minFreeMemoryMiB: 1024,
      probe: gpuProbe,
    },
    suite: () => ({ checks: [{ name: "build", result: "success" }] }),
    cleanupAdapter: baseCleanupAdapter(),
    backend: { provision: () => undefined },
  };
  return { ...options, ...overrides };
}

void test("Verifikasi penugasan runner cocok dengan API GitHub berhalaman dan menolak klaim runner", async () => {
  const fixture = assignmentFixture();
  const pages: Record<string, unknown> = {
    "1": {
      total_count: 2,
      jobs: [{ ...fixture.job, id: 4000, name: "prepare", status: "completed" }],
    },
    "2": { total_count: 2, jobs: [fixture.job] },
  };
  let called = 0;
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    called += 1;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer read-token");
    if (url.includes("/jobs?")) {
      const page = new URL(url).searchParams.get("page") ?? "1";
      const body = pages[page] ?? { total_count: 2, jobs: [] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify(fixture.run), { status: 200 }));
  };
  const result = await fetchRunnerAssignment({
    fetchImpl,
    token: "read-token",
    repositoryFullName: "gemastik2026/gemastik",
    runId: "900",
    runAttempt: "2",
    expected: fixture.expectation,
    provisioning: fixture.payload,
  });
  assert.equal(result.ok, true);
  assert.equal(result.classification, "verified");
  const assignment = result.assignment;
  assert.ok(assignment);
  assert.equal(assignment.jobId, 5001);
  assert.equal(assignment.runnerId, 77);
  assert.equal(assignment.candidateSha, SHA_B);
  assert.match(assignment.assignmentDigest, /^[0-9a-f]{64}$/);
  assert.ok(called >= 3);
  const wrongClaim = await fetchRunnerAssignment({
    fetchImpl: assignmentFetch({ expected: fixture.expectation }),
    token: "read-token",
    repositoryFullName: "gemastik2026/gemastik",
    runId: "900",
    runAttempt: "2",
    expected: fixture.expectation,
    provisioning: { ...fixture.payload, candidateSha: SHA_A },
  });
  assert.equal(wrongClaim.ok, false);
  assert.equal(wrongClaim.classification, "fatal");
});

void test("Verifikasi penugasan gagal tertutup untuk fork, job salah, ambigu, label, timeout, dan API gagal", async () => {
  const cases: Array<{
    name: string;
    run?: Record<string, unknown>;
    jobs?: Record<string, unknown>[];
    status?: number;
    classification: string;
  }> = [
    {
      name: "repo salah",
      run: {
        ...assignmentFixture().run,
        repository: { id: 999, full_name: "orang-lain/repo" },
      },
      classification: "fatal",
    },
    {
      name: "head repo fork",
      run: {
        ...assignmentFixture().run,
        head_repository: { id: 999, full_name: "fork/repo" },
      },
      classification: "fatal",
    },
    {
      name: "head repository hilang",
      run: Object.fromEntries(
        Object.entries(assignmentFixture().run).filter(([key]) => key !== "head_repository"),
      ),
      classification: "fatal",
    },
    {
      name: "workflow salah",
      run: { ...assignmentFixture().run, path: ".github/workflows/lain.yml" },
      classification: "fatal",
    },
    {
      name: "event pull_request",
      run: { ...assignmentFixture().run, event: "pull_request" },
      classification: "fatal",
    },
    {
      name: "ref staging",
      run: { ...assignmentFixture().run, head_branch: "staging" },
      classification: "fatal",
    },
    {
      name: "SHA M salah",
      run: { ...assignmentFixture().run, head_sha: SHA_B },
      classification: "fatal",
    },
    {
      name: "run id salah",
      run: { ...assignmentFixture().run, id: 899 },
      classification: "fatal",
    },
    {
      name: "attempt salah",
      run: { ...assignmentFixture().run, run_attempt: 1 },
      classification: "fatal",
    },
    {
      name: "job tidak ada",
      jobs: [{ ...assignmentFixture().job, name: "lain" }],
      classification: "pending",
    },
    {
      name: "job ambigu",
      jobs: [assignmentFixture().job, { ...assignmentFixture().job, id: 5002 }],
      classification: "fatal",
    },
    {
      name: "job queued",
      jobs: [{ ...assignmentFixture().job, status: "queued" }],
      classification: "pending",
    },
    {
      name: "job selesai",
      jobs: [{ ...assignmentFixture().job, status: "completed", conclusion: "success" }],
      classification: "fatal",
    },
    {
      name: "runner id salah",
      jobs: [{ ...assignmentFixture().job, runner_id: 78 }],
      classification: "fatal",
    },
    {
      name: "runner name salah",
      jobs: [{ ...assignmentFixture().job, runner_name: "runner-lain" }],
      classification: "fatal",
    },
    {
      name: "label unik hilang",
      jobs: [
        {
          ...assignmentFixture().job,
          labels: ["self-hosted", "linux", "x64"],
        },
      ],
      classification: "fatal",
    },
    {
      name: "label berlebih",
      jobs: [
        {
          ...assignmentFixture().job,
          labels: [...assignmentFixture().payload.labels, "label-lain"],
        },
      ],
      classification: "fatal",
    },
    {
      name: "SHA M job salah",
      jobs: [{ ...assignmentFixture().job, head_sha: SHA_B }],
      classification: "fatal",
    },
    {
      name: "campuran run",
      jobs: [{ ...assignmentFixture().job, run_id: 12345 }],
      classification: "fatal",
    },
    {
      name: "job id duplikat",
      jobs: [assignmentFixture().job, { ...assignmentFixture().job }],
      classification: "fatal",
    },
  ];
  for (const entry of cases) {
    const fixture = assignmentFixture();
    const result = await fetchRunnerAssignment({
      fetchImpl: assignmentFetch({
        expected: fixture.expectation,
        ...(entry.run ? { run: entry.run } : {}),
        ...(entry.jobs ? { jobs: entry.jobs } : {}),
      }),
      token: "read-token",
      repositoryFullName: "gemastik2026/gemastik",
      runId: "900",
      runAttempt: "2",
      expected: fixture.expectation,
      provisioning: fixture.payload,
    });
    assert.equal(result.ok, false, entry.name);
    assert.equal(result.classification, entry.classification, entry.name);
  }
  const fixture = assignmentFixture();
  const httpError: typeof fetch = () => Promise.resolve(new Response("galat", { status: 500 }));
  const apiGagal = await fetchRunnerAssignment({
    fetchImpl: httpError,
    token: "read-token",
    repositoryFullName: "gemastik2026/gemastik",
    runId: "900",
    runAttempt: "2",
    expected: fixture.expectation,
    provisioning: fixture.payload,
  });
  assert.equal(apiGagal.ok, false);
  assert.equal(apiGagal.classification, "error");
  let clock = 0;
  const timeoutFetch = assignmentFetch({
    expected: fixture.expectation,
    jobs: [{ ...fixture.job, status: "queued" }],
  });
  const timeout = await waitForRunnerAssignment({
    expected: fixture.expectation,
    provisioning: fixture.payload,
    token: "read-token",
    fetchImpl: timeoutFetch,
    timeoutMs: 100,
    pollIntervalMs: 30,
    now: () => clock,
    sleep: (milliseconds) => {
      clock += milliseconds;
      return Promise.resolve();
    },
  });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.classification, "error");
  assert.ok(timeout.errors.some((error) => error.includes("Batas waktu")));
});

void test("Pemisahan VM penerima JIT tanpa GPU dan runtime GPU menolak seluruh konfigurasi berbahaya", () => {
  const receiver = buildJitReceiverVmSpec({ runId: "900", runAttempt: "2", nonce: "receiver1234" });
  const gpu = buildGpuRuntimeSpec({
    runId: "900",
    runAttempt: "2",
    nonce: "gpu12345678",
    gpuDevices: ["1"],
  });
  assert.equal(validateJitReceiverVmSpec(receiver).ok, true);
  assert.equal(validateGpuRuntimeSpec(gpu).ok, true);
  assert.equal(validateIsolationPair(receiver, gpu).ok, true);
  const invalidReceivers: Array<[string, Record<string, unknown>]> = [
    ["GPU perangkat", { gpuDevices: ["0"] }],
    ["GPU passthrough", { gpuPassthrough: true }],
    ["mount host", { hostMounts: ["/var/run/docker.sock"] }],
    ["mount cache", { cacheMounts: ["/mnt/model-storage/ci-cache"] }],
    ["kredensial App", { appCredentials: ["APP_PRIVATE_KEY"] }],
    ["socket Docker", { dockerSocket: true }],
    ["privileged", { privileged: true }],
    ["LAN produksi", { network: { ...receiver.network, productionLan: true } }],
    ["jaringan host", { network: { ...receiver.network, hostNetwork: true } }],
    ["kontrol host", { network: { ...receiver.network, hostControl: true } }],
    ["egress privat", { network: { ...receiver.network, allowedEgress: ["10.0.0.10"] } }],
    ["egress lokal", { network: { ...receiver.network, allowedEgress: ["localhost"] } }],
    ["kanal shell", { controlChannel: { ...receiver.controlChannel, shell: true } }],
    ["kanal admin", { controlChannel: { ...receiver.controlChannel, mode: "shell" } }],
    ["tidak disposable", { disposable: false }],
    ["label tanpa nonce", { runnerLabel: "gemastik-ephemeral-900-2-tetap" }],
  ];
  for (const [name, patch] of invalidReceivers) {
    const candidate = { ...receiver, ...patch };
    assert.equal(validateJitReceiverVmSpec(candidate).ok, false, name);
  }
  const invalidGpus: Array<[string, Record<string, unknown>]> = [
    ["tidak rootless", { rootless: false }],
    ["socket Docker host", { hostDockerSocket: true }],
    ["GPU kosong", { gpuDevices: [] }],
    ["GPU semua", { gpuDevices: ["all"] }],
    ["kredensial permanen", { permanentCredentials: ["APP_PRIVATE_KEY"] }],
    ["mount host", { hostMounts: ["/srv/production"] }],
    ["LAN produksi", { network: { ...gpu.network, productionLan: true } }],
    ["jaringan host", { network: { ...gpu.network, hostNetwork: true } }],
    ["tidak staging only", { stagingOnly: false }],
  ];
  for (const [name, patch] of invalidGpus) {
    assert.equal(validateGpuRuntimeSpec({ ...gpu, ...patch }).ok, false, name);
  }
  assert.equal(validateIsolationPair(receiver, { ...gpu, runtimeName: receiver.vmName }).ok, false);
  assert.equal(validateIsolationPair(receiver, { ...gpu, nonce: receiver.nonce }).ok, false);
  assert.equal(validateIsolationPair(receiver, { ...gpu, runKey: "901-2" }).ok, false);
  const handle: ReceiverVmHandle = {
    vmName: receiver.vmName,
    vmId: "vm-1",
    runnerLabel: receiver.runnerLabel,
    nonce: receiver.nonce,
  };
  assert.equal(verifyObservedReceiverVm({ handle, spec: receiver, observed: receiver }).ok, true);
  assert.equal(
    verifyObservedReceiverVm({
      handle,
      spec: receiver,
      observed: { ...receiver, gpuDevices: ["0"] },
    }).ok,
    false,
  );
  const proof = createIsolationProof(receiver, gpu, receiver, true);
  assert.equal(validateJitIsolationProof(proof).ok, true);
  assert.equal(validateJitIsolationProof({ ...proof, isolationVerified: false }).ok, false);
});

void test("Supervisor memverifikasi penugasan sebelum GPU lalu memisahkan VM JIT dari runtime GPU", async () => {
  await withTempAsync("ephemeral-isolated-", async (root) => {
    const fixture = assignmentFixture("901", "2");
    const events: string[] = [];
    let backendProvisioned = false;
    let suiteAssignmentDigest = "";
    const controller = makeController(fixture.receiver);
    const base = makeIsolatedOptions(root, {
      controller,
      backend: {
        provision() {
          backendProvisioned = true;
          events.push("gpu-runtime");
        },
      },
      suite: (started: StartedRun, assignment) => {
        events.push("suite");
        suiteAssignmentDigest = assignment.assignmentDigest;
        assert.equal(started.inventory.status, "ready");
        return { checks: [{ name: "build", result: "success" }] };
      },
    });
    const fetchImpl = assignmentFetch({ expected: fixture.expectation });
    const options = {
      ...base,
      assignment: {
        ...base.assignment,
        fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => {
          events.push("assignment-api");
          return fetchImpl(input, init);
        },
      },
    };
    const result = await runIsolatedSupervisedJob(options);
    assert.equal(result.promotionAllowed, true);
    assert.equal(result.jobError, undefined);
    assert.equal(result.cleanup.ok, true);
    assert.equal(result.gpuRuntimeProvisioned, true);
    assert.equal(result.receiverVmDestroyed, true);
    assert.equal(controller.creates, 1);
    assert.equal(controller.deliveries, 1);
    assert.equal(controller.destroys, 1);
    assert.equal(controller.removedJits, 1);
    assert.equal(backendProvisioned, true);
    assert.match(suiteAssignmentDigest, /^[0-9a-f]{64}$/);
    assert.ok(events.indexOf("assignment-api") < events.indexOf("gpu-runtime"));
    assert.ok(events.indexOf("gpu-runtime") < events.indexOf("suite"));
    assert.equal(existsSync(runnerProvisioningRecordFile(options.stateRoot, "901-2")), true);
    const provisioning = readRunnerProvisioningRecord({
      stateRoot: options.stateRoot,
      runKey: "901-2",
      signingKey: "supervisor-key",
    });
    assert.equal(provisioning.ok, true, provisioning.errors.join("; "));
    assert.equal(provisioning.record?.runnerId, fixture.payload.runnerId);
    const gate = verifyPromotionGate({
      stateRoot: options.stateRoot,
      runId: "901",
      runAttempt: "2",
      sha: SHA_B,
      signingKey: "supervisor-key",
      checks: [{ name: "build", result: "success" }],
      mainSha: SHA_A,
      requireAssignment: true,
    });
    assert.equal(gate.ok, true, gate.errors.join("; "));
    const evidenceFile = path.join(options.stateRoot, "evidence", "901-2.assignment.json");
    const verified = verifyRunnerAssignmentEvidenceFile({
      stateRoot: options.stateRoot,
      runKey: "901-2",
      signingKey: "supervisor-key",
      expected: { runId: "901", runAttempt: "2", candidateSha: SHA_B, mainSha: SHA_A },
    });
    assert.equal(verified.ok, true);
    assert.equal(existsSync(evidenceFile), true);
    const tampered: unknown = JSON.parse(readFileSync(evidenceFile, "utf8"));
    assert.ok(isRecord(tampered));
    tampered["runnerId"] = 999;
    assert.equal(
      verifyRunnerAssignmentEvidence(tampered, {
        signingKey: "supervisor-key",
        expected: { runId: "901", runAttempt: "2", candidateSha: SHA_B, mainSha: SHA_A },
      }).ok,
      false,
    );
  });
});

void test("Supervisor memblokir GPU, memusnahkan VM, dan membatalkan lease saat penugasan gagal atau timeout", async () => {
  const scenarios: Array<{
    name: string;
    fetchFactory: (expected: AssignmentExpectation) => typeof fetch;
    timeoutMs?: number;
    clock?: boolean;
  }> = [
    {
      name: "runner salah",
      fetchFactory: (expected) =>
        assignmentFetch({
          expected,
          jobs: [{ ...assignmentFixture().job, runner_id: 999 }],
        }),
    },
    {
      name: "job ambigu",
      fetchFactory: (expected) =>
        assignmentFetch({
          expected,
          jobs: [assignmentFixture().job, { ...assignmentFixture().job, id: 5002 }],
        }),
    },
    {
      name: "API gagal",
      fetchFactory: () => () => Promise.resolve(new Response("galat", { status: 503 })),
    },
    {
      name: "timeout antre",
      timeoutMs: 60,
      clock: true,
      fetchFactory: (expected) =>
        assignmentFetch({
          expected,
          jobs: [{ ...assignmentFixture().job, status: "queued" }],
        }),
    },
  ];
  for (const scenario of scenarios) {
    await withTempAsync("ephemeral-isolated-fail-", async (root) => {
      const fixture = assignmentFixture("902", "2");
      let backendProvisioned = false;
      let suiteCalled = false;
      const controller = makeController(fixture.receiver);
      let clock = 0;
      const base = makeIsolatedOptions(root, {
        runId: "902",
        runAttempt: "2",
        receiverVm: fixture.receiver,
        gpuRuntime: fixture.gpu,
        controller,
        assignment: {
          token: "read-token",
          fetchImpl: scenario.fetchFactory(fixture.expectation),
          timeoutMs: scenario.timeoutMs ?? 1000,
          pollIntervalMs: 10,
          sleep: (milliseconds) => {
            clock += milliseconds;
            return Promise.resolve();
          },
          now: () => clock,
        },
        backend: {
          provision() {
            backendProvisioned = true;
          },
        },
        suite: () => {
          suiteCalled = true;
          return { checks: [{ name: "build", result: "success" }] };
        },
      });
      const result = await runIsolatedSupervisedJob(base);
      assert.equal(result.promotionAllowed, false, scenario.name);
      assert.equal(backendProvisioned, false, scenario.name);
      assert.equal(suiteCalled, false, scenario.name);
      assert.equal(result.gpuRuntimeProvisioned, false, scenario.name);
      assert.equal(controller.creates, 1, scenario.name);
      assert.equal(controller.destroys, 1, scenario.name);
      assert.equal(controller.removedJits, 1, scenario.name);
      assert.equal(
        result.cleanup.ok,
        true,
        `${scenario.name}: ${result.cleanup.residue.join("; ")}`,
      );
      assert.ok(
        result.checks.some((check) => check.result === "failure"),
        scenario.name,
      );
      const gate = verifyPromotionGate({
        stateRoot: base.stateRoot,
        runId: "902",
        runAttempt: "2",
        sha: SHA_B,
        signingKey: "supervisor-key",
        checks: [{ name: "build", result: "success" }],
      });
      assert.equal(gate.ok, false, scenario.name);
      assert.ok(
        gate.errors.some((error) => error.includes("penugasan")),
        scenario.name,
      );
      const inventory = loadRunInventory(base.stateRoot, "902-2");
      assert.equal(inventory?.status, "cleaned", scenario.name);
    });
  }
});

void test("Isolasi VM tidak terbukti gagal sebelum GPU dan isolasi tidak valid tidak membuat resource", async () => {
  await withTempAsync("ephemeral-isolated-proof-", async (root) => {
    const fixture = assignmentFixture("903", "2");
    let backendProvisioned = false;
    const controller = makeController(fixture.receiver, {
      observed: () => ({ ...fixture.receiver, hostMounts: ["/srv/production"] }),
    });
    const base = makeIsolatedOptions(root, {
      runId: "903",
      runAttempt: "2",
      receiverVm: fixture.receiver,
      gpuRuntime: fixture.gpu,
      controller,
      backend: {
        provision() {
          backendProvisioned = true;
        },
      },
    });
    const failed = await runIsolatedSupervisedJob(base);
    assert.equal(failed.promotionAllowed, false);
    assert.equal(backendProvisioned, false);
    assert.equal(controller.creates, 1);
    assert.equal(controller.destroys, 1);
    assert.equal(failed.gpuRuntimeProvisioned, false);
    assert.equal(failed.cleanup.ok, true);
  });
  await withTempAsync("ephemeral-isolated-invalid-", async (root) => {
    const fixture = assignmentFixture("904", "2");
    let controllerCreated = 0;
    let backendProvisioned = false;
    const controller = makeController(fixture.receiver);
    const options = makeIsolatedOptions(root, {
      runId: "904",
      runAttempt: "2",
      receiverVm: { ...fixture.receiver, gpuDevices: ["0"] },
      gpuRuntime: fixture.gpu,
      controller: {
        ...controller,
        provisionReceiverVm(spec) {
          controllerCreated += 1;
          return controller.provisionReceiverVm(spec);
        },
      },
      backend: {
        provision() {
          backendProvisioned = true;
        },
      },
    });
    await assert.rejects(() => runIsolatedSupervisedJob(options), /gpuDevices harus kosong/);
    assert.equal(controllerCreated, 0);
    assert.equal(backendProvisioned, false);
    assert.equal(
      existsSync(path.join(options.stateRoot, "runs", "904-2", "inventory.json")),
      false,
    );
  });
});

void test("Supervisor menjalankan suite tetap dari pengendali tanpa mewarisi environment runner", () => {
  withTemp("ephemeral-trusted-suite-", (root) => {
    const realControllerRoot = path.join(root, "controller");
    const candidateDir = path.join(root, "candidate");
    const runRoot = path.join(root, "run");
    const output = path.join(root, "staging-evidence.json");
    const suiteRelative = path.join("infra", "ephemeral-staging", "scripts", "staging-suite.ts");
    writeFile(path.join(realControllerRoot, suiteRelative), "// suite tepercaya\n");
    const controllerRoot =
      process.platform === "win32" ? realControllerRoot : path.join(root, "controller-current");
    if (process.platform !== "win32") {
      symlinkSync(realControllerRoot, controllerRoot, "dir");
    }
    mkdirSync(candidateDir, { recursive: true });
    mkdirSync(runRoot, { recursive: true });
    const identity = {
      runId: "100",
      runAttempt: "2",
      mainSha: SHA_A,
      candidateSha: SHA_B,
      repositoryFullName: "gemastik2026/gemastik",
      repositoryId: 123,
      correlationId: "corr-100-2",
      mode: "warm" as const,
      assignmentDigest: "e".repeat(64),
      receiverVmName: "gemastik-jit-100-2-abc",
      gpuRuntimeName: "gemastik-gpu-100-2-def",
    };
    const seen: Array<{ env: Record<string, string>; args: string[] }> = [];
    const success = runTrustedStagingSuite({
      runner: {
        run(_command, args, options) {
          seen.push({ args, env: options?.env ?? {} });
          assert.equal(options?.env?.["RUNNER_NAME"], undefined);
          assert.equal(options?.env?.["GITHUB_ACTIONS"], undefined);
          writeFile(
            output,
            JSON.stringify({
              candidateSha: SHA_B,
              expectedMainSha: SHA_A,
              runId: "100",
              runAttempt: "2",
              assignmentDigest: identity.assignmentDigest,
              execution: {
                runtime: "supervisor-gpu-runtime",
                receiverVm: identity.receiverVmName,
                gpuRuntime: identity.gpuRuntimeName,
                runnerVmSeparated: true,
              },
              checks: [{ name: "build", status: "success" }],
            }),
          );
          return { status: 0, stdout: "", stderr: "" };
        },
      },
      controllerRoot,
      candidateDir,
      runRoot,
      outputFile: output,
      identity,
    });
    assert.equal(success.error, undefined);
    assert.deepEqual(success.checks, [{ name: "build", result: "success" }]);
    const firstRun = seen[0];
    assert.ok(firstRun);
    assert.equal(firstRun.args.includes(path.join(realControllerRoot, suiteRelative)), true);
    assert.equal(firstRun.env["STAGING_EXECUTION_RUNTIME"], "supervisor-gpu-runtime");
    assert.equal(firstRun.env["PATH"]?.split(path.delimiter)[0], path.dirname(process.execPath));
    const mismatch = runTrustedStagingSuite({
      runner: {
        run() {
          writeFile(
            output,
            JSON.stringify({
              candidateSha: SHA_A,
              expectedMainSha: SHA_A,
              runId: "100",
              runAttempt: "2",
              assignmentDigest: identity.assignmentDigest,
              execution: {
                runtime: "supervisor-gpu-runtime",
                receiverVm: identity.receiverVmName,
                gpuRuntime: identity.gpuRuntimeName,
                runnerVmSeparated: true,
              },
              checks: [{ name: "build", status: "success" }],
            }),
          );
          return { status: 0, stdout: "", stderr: "" };
        },
      },
      controllerRoot,
      candidateDir,
      runRoot,
      outputFile: output,
      identity,
    });
    assert.match(mismatch.error ?? "", /tidak terikat/);
    const failed = runTrustedStagingSuite({
      runner: {
        run() {
          return { status: 1, stdout: "", stderr: "gagal" };
        },
      },
      controllerRoot,
      candidateDir,
      runRoot,
      outputFile: output,
      identity,
    });
    assert.match(failed.error ?? "", /suite staging gagal/);
  });
});

void test("Suite tepercaya meneruskan env aman, DOCKER_HOST rootless, dan timeout 160 menit", () => {
  withTemp("ephemeral-trusted-env-", (root) => {
    const controllerRoot = path.join(root, "controller");
    const candidateDir = path.join(root, "candidate");
    const runRoot = path.join(root, "run");
    const output = path.join(root, "staging-evidence.json");
    const buildCacheRoot = path.join(root, "cache");
    mkdirSync(buildCacheRoot, { recursive: true });
    writeFile(
      path.join(controllerRoot, "infra", "ephemeral-staging", "scripts", "staging-suite.ts"),
      "// suite tepercaya\n",
    );
    mkdirSync(candidateDir, { recursive: true });
    mkdirSync(runRoot, { recursive: true });
    const identity = {
      runId: "100",
      runAttempt: "2",
      mainSha: SHA_A,
      candidateSha: SHA_B,
      repositoryFullName: "gemastik2026/gemastik",
      repositoryId: 123,
      correlationId: "corr-100-2",
      mode: "warm" as const,
      assignmentDigest: "e".repeat(64),
      receiverVmName: "gemastik-jit-100-2-abc",
      gpuRuntimeName: "gemastik-gpu-100-2-def",
    };
    let seenEnv: Record<string, string> = {};
    let seenArgs: readonly string[] = [];
    let seenTimeout: number | undefined;
    const result = runTrustedStagingSuite({
      runner: {
        run(_command, args, options) {
          seenArgs = args;
          seenEnv = options?.env ?? {};
          seenTimeout = options?.timeoutMs;
          writeFile(
            output,
            JSON.stringify({
              candidateSha: SHA_B,
              expectedMainSha: SHA_A,
              runId: "100",
              runAttempt: "2",
              assignmentDigest: identity.assignmentDigest,
              execution: {
                runtime: "supervisor-gpu-runtime",
                receiverVm: identity.receiverVmName,
                gpuRuntime: identity.gpuRuntimeName,
                runnerVmSeparated: true,
              },
              checks: [{ name: "build", status: "success" }],
            }),
          );
          return { status: 0, stdout: "", stderr: "" };
        },
      },
      controllerRoot,
      candidateDir,
      runRoot,
      outputFile: output,
      identity,
      dockerHost: "unix:///run/user/1000/docker.sock",
      buildCacheRoot,
      extraEnv: {
        E2E_CONTROLLED_PAGE_URL: "http://controlled.synthetic.test/berita-100-2",
        STAGING_OLLAMA_TAGS_URL: "http://127.0.0.1:11434/api/tags",
        APP_PRIVATE_KEY: "rahasia-app",
        SUPERVISOR_SIGNING_KEY: "rahasia-hmac",
        SUPERVISOR_SSH_KEY: "rahasia-ssh",
        GITHUB_TOKEN: "rahasia-token",
        RUNNER_NAME: "runner-terlarang",
        PATH: "/usr/bin",
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(seenTimeout, 160 * 60 * 1000);
    const cacheRootIndex = seenArgs.indexOf("--build-cache-root");
    assert.ok(cacheRootIndex >= 0);
    assert.equal(seenArgs[cacheRootIndex + 1], buildCacheRoot);
    assert.equal(seenEnv["PATH"]?.split(path.delimiter)[0], path.dirname(process.execPath));
    assert.equal(seenEnv["DOCKER_HOST"], "unix:///run/user/1000/docker.sock");
    assert.equal(
      seenEnv["E2E_CONTROLLED_PAGE_URL"],
      "http://controlled.synthetic.test/berita-100-2",
    );
    for (const forbidden of [
      "APP_PRIVATE_KEY",
      "SUPERVISOR_SIGNING_KEY",
      "SUPERVISOR_SSH_KEY",
      "GITHUB_TOKEN",
      "RUNNER_NAME",
    ]) {
      assert.equal(seenEnv[forbidden], undefined, forbidden);
    }
    assert.ok((seenEnv["NPM_CONFIG_CACHE"] ?? "").startsWith(runRoot));
    assert.ok((seenEnv["PLAYWRIGHT_BROWSERS_PATH"] ?? "").startsWith(runRoot));
  });
});

void test("PATH suite memprioritaskan Node proses dan menolak npm yang hilang", () => {
  withTemp("ephemeral-suite-path-", (root) => {
    const binDir = path.join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const nodeName = process.platform === "win32" ? "node.exe" : "node";
    const npmName = process.platform === "win32" ? "npm.cmd" : "npm";
    const nodePath = path.join(binDir, nodeName);
    const npmPath = path.join(binDir, npmName);
    writeFile(nodePath, "node fixture\n");
    writeFile(npmPath, "npm fixture\n");
    chmodSync(nodePath, 0o700);
    chmodSync(npmPath, 0o700);
    const systemDir = path.join(root, "system-bin");
    const secondSystemDir = path.join(root, "second-system-bin");
    const ok = resolveSuiteRuntimePath({
      execPath: nodePath,
      inheritedPath: ["relative/bin", "", systemDir, secondSystemDir].join(path.delimiter),
      pythonVenvBin: path.join(root, "venv", "bin"),
      platform: process.platform,
    });
    assert.ok(ok.ok);
    const entries = ok.path.split(path.delimiter);
    assert.equal(entries[0], binDir);
    assert.equal(entries[1], path.join(root, "venv", "bin"));
    assert.equal(entries.includes("relative/bin"), false);
    assert.equal(entries.includes(""), false);
    assert.ok(entries.includes(systemDir));
    assert.ok(entries.includes(secondSystemDir));
    rmSync(npmPath);
    const missingNpm = resolveSuiteRuntimePath({
      execPath: nodePath,
      inheritedPath: `${systemDir}${path.delimiter}${secondSystemDir}`,
      pythonVenvBin: null,
      platform: process.platform,
    });
    assert.ok(!missingNpm.ok);
    assert.match(missingNpm.error, /npm|Toolchain/);
  });
});

void test("Rekaman provisioning bertanda tangan menolak perubahan dan masa berlaku habis", () => {
  const fixture = assignmentFixture();
  const record = signRunnerProvisioningRecord(fixture.payload, "supervisor-key");
  assert.equal(verifySignedRunnerProvisioningRecord(record, "supervisor-key", new Date()).ok, true);
  assert.equal(
    verifySignedRunnerProvisioningRecord({ ...record, runnerId: 99 }, "supervisor-key", new Date())
      .ok,
    false,
  );
  assert.equal(
    verifySignedRunnerProvisioningRecord(
      record,
      "supervisor-key",
      new Date(Date.parse(record.expiresAt) + 1_000),
    ).ok,
    false,
  );
});

void test("Opsi backend cache build-image mempertahankan gha dan mendukung server", () => {
  const matrix = parseMatrix(
    JSON.stringify({
      dockerfile: "systems/platform/api/Dockerfile",
      target: "final",
      context: ".",
      platform: "linux/amd64",
      slug: "platform-api",
      services: "platform-api",
      args: JSON.stringify({ AI_PLANE_RELEASE_SHA: "${AI_PLANE_RELEASE_SHA}" }),
    }),
  );
  const baseOptions = {
    matrixJson: "{}",
    tag: "gemastik-ci:test",
    cacheBackend: "gha" as const,
    sha: SHA_A,
  };
  const gha = dockerBuildArgs(baseOptions, matrix);
  assert.ok(gha.args.includes("type=gha,scope=gemastik-platform-api-linux-amd64"));
  assert.ok(gha.args.includes("--cache-to"));
  assert.equal(normalizeCacheBackend("local"), "buildkit");
  const registry = dockerBuildArgs(
    {
      ...baseOptions,
      cacheBackend: "registry",
      cacheRef: "localhost:5000/gemastik/cache",
    },
    matrix,
  );
  assert.ok(registry.args.includes("--cache-to"));
  assert.ok(
    registry.args.some((arg) => arg.startsWith("type=registry,ref=localhost:5000/gemastik/cache")),
  );
  assert.throws(
    () => dockerBuildArgs({ ...baseOptions, cacheBackend: "registry" }, matrix),
    /cache-ref/,
  );
  withTemp("ephemeral-build-image-", (root) => {
    const quarantine = path.join(root, "quarantine");
    const server = dockerBuildArgs(
      {
        ...baseOptions,
        cacheBackend: "server",
        cacheRef: "localhost:5000/gemastik/cache",
        cacheDir: quarantine,
      },
      matrix,
    );
    assert.ok(server.args.some((arg) => arg.startsWith("type=registry,ref=localhost:5000")));
    assert.ok(
      server.args.some((arg) =>
        arg.startsWith(`type=local,dest=${path.join(quarantine, "platform-api-linux-amd64")}`),
      ),
    );
    assert.equal(
      server.cache.metadataPath,
      path.resolve(path.join(quarantine, "platform-api-linux-amd64.build-cache.json")),
    );
    const noExport = dockerBuildArgs(
      {
        ...baseOptions,
        cacheBackend: "buildkit",
        cacheTo: "false",
        cacheDir: quarantine,
      },
      matrix,
    );
    assert.ok(!noExport.args.includes("--cache-to"));
    assert.equal(noExport.cache.exportDir, undefined);
  });
  const parsed = parseArgs([
    "--matrix-json",
    "{}",
    "--tag",
    "image:test",
    "--cache-backend",
    "server",
    "--cache-ref",
    "localhost:5000/cache",
    "--cache-dir",
    "quarantine",
  ]);
  assert.equal(parsed.cacheBackend, "server");
  assert.equal(validateCacheReference("localhost:5000/a/b"), "localhost:5000/a/b");
  assert.throws(() => validateCacheReference("http://user:pass@host/x"));
  assert.equal(validateBuildArgs({ FOO: "bar" }).length, 0);
  assert.ok(validateBuildArgs({ API_TOKEN: "abc" }).length > 0);
  assert.ok(validateBuildArgs({ E2E: "true" }).length > 0);
  assert.ok(
    validateBuildArgs({
      VALUE: ["ghp", "_", "abcdefghijklmnopqrstuvwxyz0123456789"].join(""),
    }).length > 0,
  );
});

void test("build-image dependency VM memakai output tanpa load dan metadata Buildx terpisah", () => {
  const matrix = parseMatrix(
    JSON.stringify({
      dockerfile: "systems/ai-plane/mineru/Dockerfile",
      target: "dependencies",
      context: ".",
      platform: "linux/amd64",
      slug: "mineru-dependencies",
      services: "mineru-api",
      args: "{}",
    }),
  );
  const baseOptions = {
    matrixJson: "{}",
    tag: "gemastik-dependency-mineru:test",
    cacheBackend: "buildkit" as const,
    cacheDir: path.resolve("quarantine"),
    metadataOutput: path.resolve("metadata.json"),
    sha: SHA_A,
  };
  const normal = dockerBuildArgs(baseOptions, matrix);
  assert.ok(normal.args.includes("--load"));
  assert.equal(normal.args.includes("--output"), false);
  assert.equal(normal.args.includes("--metadata-file"), false);
  assert.equal(normal.buildxMetadataPath, undefined);
  const dependencyVm = dockerBuildArgs({ ...baseOptions, dependencyVm: true }, matrix);
  assert.equal(dependencyVm.args.includes("--load"), false);
  const outputIndex = dependencyVm.args.indexOf("--output");
  assert.ok(outputIndex >= 0);
  assert.deepEqual(dependencyVm.args.slice(outputIndex, outputIndex + 2), [
    "--output",
    "type=image,push=false,store=false",
  ]);
  const metadataIndex = dependencyVm.args.indexOf("--metadata-file");
  assert.ok(metadataIndex >= 0);
  const buildxMetadataPath = dependencyVm.buildxMetadataPath;
  assert.ok(buildxMetadataPath);
  assert.notEqual(buildxMetadataPath, path.resolve("metadata.json"));
  assert.deepEqual(dependencyVm.args.slice(metadataIndex, metadataIndex + 2), [
    "--metadata-file",
    buildxMetadataPath,
  ]);
  const parsed = parseArgs(["--matrix-json", "{}", "--tag", "image:test", "--dependency-vm"]);
  assert.equal(parsed.dependencyVm, true);
  withTemp("ephemeral-buildx-metadata-", (root) => {
    const metadataFile = path.join(root, "buildx.json");
    writeFile(
      metadataFile,
      JSON.stringify({ "containerimage.digest": `sha256:${"d".repeat(64)}` }),
    );
    assert.equal(readBuildxMetadataDigest(metadataFile), `sha256:${"d".repeat(64)}`);
    assert.throws(() => parseBuildxMetadataDigest({ "containerimage.digest": "sha256:invalid" }));
    assert.throws(() => readBuildxMetadataDigest(undefined));
  });
});

void test("build-image memilih banyak sumber cache lokal berdasarkan prioritas", () => {
  withTemp("ephemeral-build-cache-priority-", (root) => {
    const shared = path.join(root, "shared");
    const privateDir = path.join(root, "private");
    const duplicateShared = path.join(root, "shared-copy");
    for (const directory of [shared, privateDir, duplicateShared]) {
      mkdirSync(directory, { recursive: true });
    }
    writeFile(path.join(shared, "index.json"), '{"manifests":["shared"]}');
    writeFile(path.join(duplicateShared, "index.json"), '{"manifests":["shared"]}');
    writeFile(path.join(privateDir, "index.json"), '{"manifests":["private"]}');
    const sources = selectCacheFromDirs([shared, privateDir, duplicateShared, shared]);
    assert.deepEqual(
      sources.map((source) => source.directory),
      [path.resolve(shared), path.resolve(privateDir)],
    );
    const duplicateSource = selectCacheFromDirs([duplicateShared]);
    assert.equal(sources[0]?.indexDigest, duplicateSource[0]?.indexDigest);
    assert.notEqual(sources[1]?.indexDigest, duplicateSource[0]?.indexDigest);
    const matrix = parseMatrix(
      '{"dockerfile":"systems/platform/api/Dockerfile","target":"final","context":".","platform":"linux/amd64","slug":"platform-api","services":"platform-api","args":"{}"}',
    );
    const built = dockerBuildArgs(
      {
        matrixJson: "{}",
        tag: "gemastik-ci:test",
        cacheBackend: "buildkit",
        cacheDir: path.join(root, "quarantine"),
        cacheFromDirs: [shared, privateDir],
        builder: "gemastik-builder-test",
        cacheTo: "false",
      },
      matrix,
    );
    const cacheFrom = built.args.filter((_arg, index) => built.args[index - 1] === "--cache-from");
    assert.deepEqual(cacheFrom, [
      `type=local,src=${path.resolve(shared)}`,
      `type=local,src=${path.resolve(privateDir)}`,
    ]);
    assert.equal(built.args[2], "--builder");
    assert.equal(built.args[3], "gemastik-builder-test");
    const parsed = parseArgs([
      "--matrix-json",
      "{}",
      "--tag",
      "image:test",
      "--cache-from-dir",
      shared,
      "--cache-from-dir",
      privateDir,
      "--builder",
      "builder-a",
    ]);
    assert.deepEqual(parsed.cacheFromDirs, [path.resolve(shared), path.resolve(privateDir)]);
    assert.equal(parsed.builder, "builder-a");
    assert.throws(() =>
      parseArgs(["--matrix-json", "{}", "--tag", "image:test", "--cache-from-dir", `${shared},x`]),
    );
    assert.throws(() =>
      parseArgs(["--matrix-json", "{}", "--tag", "image:test", "--builder", "../x"]),
    );
  });
});

void test("kunci input cache build mengikuti platform, lock, dan builder tanpa SHA rilis", () => {
  withTemp("ephemeral-build-cache-key-", (root) => {
    const dockerfile = "systems/ai-plane/mineru/Dockerfile";
    writeFile(
      path.join(root, dockerfile),
      [
        "FROM vllm/vllm-openai:v0.35.0@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56 AS runtime",
        "ARG AI_PLANE_RELEASE_SHA=unknown",
        'LABEL revision="${AI_PLANE_RELEASE_SHA}"',
      ].join("\n"),
    );
    writeFile(path.join(root, "systems/ai-plane/mineru/requirements.lock"), "a==1\n");
    writeFile(path.join(root, "package-lock.json"), "{}");
    writeFile(
      path.join(root, "systems/ai-plane/models.lock.json"),
      JSON.stringify({
        dockerImages: {
          "vllm/vllm-openai:v0.35.0":
            "sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56",
        },
      }),
    );
    const baseOptions = {
      root,
      dockerfile,
      target: "runtime",
      platform: "linux/amd64",
      args: { AI_PLANE_RELEASE_SHA: "a".repeat(40), FOO: "bar" },
      builderVersion: "buildkit-a",
    };
    const base = resolveBuildCacheInputs(baseOptions);
    const releaseChanged = resolveBuildCacheInputs({
      ...baseOptions,
      args: { AI_PLANE_RELEASE_SHA: "b".repeat(40), FOO: "bar" },
    });
    assert.equal(base.key, releaseChanged.key);
    assert.equal(base.modelLockSha256?.length, 64);
    assert.equal(base.lockFiles.length, 2);
    const platformChanged = resolveBuildCacheInputs({ ...baseOptions, platform: "linux/arm64" });
    assert.notEqual(platformChanged.key, base.key);
    const builderChanged = resolveBuildCacheInputs({
      ...baseOptions,
      builderVersion: "buildkit-b",
    });
    assert.notEqual(builderChanged.key, base.key);
    writeFile(path.join(root, "systems/ai-plane/mineru/requirements.lock"), "a==2\n");
    const lockChanged = resolveBuildCacheInputs(baseOptions);
    assert.notEqual(lockChanged.key, base.key);
    writeFile(
      path.join(root, "systems/ai-plane/models.lock.json"),
      JSON.stringify({
        dockerImages: { "vllm/vllm-openai:v0.35.0": `sha256:${"f".repeat(64)}` },
      }),
    );
    assert.throws(() => resolveBuildCacheInputs(baseOptions), /tidak cocok/);
  });
});
