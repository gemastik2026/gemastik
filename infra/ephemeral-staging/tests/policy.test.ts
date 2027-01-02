import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { planCacheEviction, GIB } from "../scripts/cache-policy.ts";
import {
  createFinalizerEvidence,
  createInventoryManifest,
  makeCleanupEvidence,
  signEvidence,
  verifyCleanupEvidence,
  verifyFinalizerEvidence,
  verifyInventoryManifest,
  verifySignedEvidence,
} from "../scripts/lib/evidence.ts";
import {
  verifyBuildCoverage,
  verifyCheckResults,
  verifyOllamaHostEvidence,
  verifyRunEvidence,
} from "../scripts/verify-run-evidence.ts";
import { evaluatePromotionGate } from "../scripts/promotion-gate.ts";
import {
  validateBindMount,
  validateComposeIsolation,
  validateResourceName,
} from "../scripts/isolation-policy.ts";
import { validateWorkflowInputs } from "../scripts/validate-inputs.ts";
import { validatePrivilegedContext, validateRepositoryIdentity } from "../scripts/lib/identity.ts";
import { isRecord } from "../scripts/lib/contracts.ts";
import {
  CLEANUP_SECRET,
  CORRELATION,
  JOB_ID,
  REPOSITORY,
  REPOSITORY_ID,
  RUN_ATTEMPT,
  RUN_ID,
  RUNNER_ID,
  SHA_A,
  SHA_B,
  makeSignedCleanup,
  requiredChecksConfig,
  validFinalizerEvidence,
  validRunEvidence,
  validStagingEvidence,
} from "./helpers.ts";
import type { CleanupOverrides } from "./helpers.ts";

const configFile = fileURLToPath(new URL("../config/cache-policy.json", import.meta.url));
const hostPolicyFile = fileURLToPath(new URL("../config/host-policy.json", import.meta.url));

function readJsonRecord(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(parsed)) throw new Error("Konfigurasi harus berupa objek");
  return parsed;
}

const cacheConfig = readJsonRecord(configFile);
const hostPolicy = readJsonRecord(hostPolicyFile);

function signedCleanup(secret: string, overrides: CleanupOverrides = {}) {
  const payload = makeCleanupEvidence({
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    candidateSha: SHA_B,
    expectedMainSha: SHA_A,
    correlationId: CORRELATION,
    created: ["dir:/srv/run", "container:abc"],
    completedAt: "2026-12-28T00:00:00.000Z",
    ...overrides,
  });
  return signEvidence(payload, secret);
}

interface SupervisorPayload {
  schemaVersion: number;
  runId: string;
  runAttempt: string;
  runKey: string;
  sha: string;
  cleanupAttempt: number;
  cleanedAt: string;
  ok: boolean;
  residue: string[];
  protectedIntact: boolean;
  inventoryDigest: string;
  removedCount: number;
}

function supervisorCleanup(secret: string, overrides: Partial<SupervisorPayload> = {}) {
  const payload: SupervisorPayload = {
    schemaVersion: 1,
    runId: String(RUN_ID),
    runAttempt: String(RUN_ATTEMPT),
    runKey: `${String(RUN_ID)}-${String(RUN_ATTEMPT)}`,
    sha: SHA_B,
    cleanupAttempt: 1,
    cleanedAt: "2026-12-28T00:00:00.000Z",
    ok: true,
    residue: [],
    protectedIntact: true,
    inventoryDigest: "d".repeat(64),
    removedCount: 2,
    ...overrides,
  };
  const hmac = createHmac("sha256", secret).update(JSON.stringify(payload)).digest("hex");
  return { ...payload, hmac };
}

void test("cache policy menerapkan kuota 200 GiB dan LRU mulai 80%", () => {
  const entries = [
    { key: "old-free", class: "models", sizeBytes: 70 * GIB, lastUsedAt: 1 },
    { key: "new-free", class: "models", sizeBytes: 70 * GIB, lastUsedAt: 2 },
    {
      key: "protected",
      class: "oci",
      sizeBytes: 50 * GIB,
      lastUsedAt: 0,
      protectedBy: ["ref:main"],
    },
    { key: "npm-old", class: "npm", sizeBytes: 5 * GIB, lastUsedAt: 3 },
  ];
  const result = planCacheEviction({
    config: cacheConfig,
    entries,
    protectedRefs: ["ref:main"],
    capacity: {
      modelDiskFreeBytes: 140 * GIB,
      plannedTemporaryBytes: 20 * GIB,
    },
  });
  assert.equal(result.allowed, true);
  assert.deepEqual(result.evictions, ["old-free"]);
  assert.equal(result.usageAfterBytes, 125 * GIB);
  assert.equal(result.modelFreeAfterBytes, 140 * GIB + 70 * GIB - 20 * GIB);
  assert.ok(result.evictions.every((key: string) => key !== "protected"));
});

void test("cache policy memblokir provisioning saat kuota atau ruang disk tidak cukup", () => {
  const protectedOverQuota = planCacheEviction({
    config: cacheConfig,
    entries: [
      {
        key: "protected",
        class: "models",
        sizeBytes: 90 * GIB,
        lastUsedAt: 1,
        protectedBy: ["ref:main"],
      },
    ],
    protectedRefs: ["ref:main"],
    capacity: { modelDiskFreeBytes: 200 * GIB, plannedTemporaryBytes: 0 },
  });
  assert.equal(protectedOverQuota.allowed, false);
  assert.ok(protectedOverQuota.reasons.includes("kuota-kelas-models-terlampaui"));
  const noDisk = planCacheEviction({
    config: cacheConfig,
    entries: [{ key: "small", class: "npm", sizeBytes: 1 * GIB, lastUsedAt: 1 }],
    capacity: { modelDiskFreeBytes: 100 * GIB, plannedTemporaryBytes: 10 * GIB },
  });
  assert.equal(noDisk.allowed, false);
  assert.ok(noDisk.reasons.includes("ruang-disk-model-tidak-cukup"));
  const systemDisk = planCacheEviction({
    config: cacheConfig,
    entries: [],
    capacity: {
      modelDiskFreeBytes: 300 * GIB,
      plannedTemporaryBytes: 0,
      systemDiskFreeBytes: 5 * GIB,
      plannedSystemTemporaryBytes: 1 * GIB,
    },
  });
  assert.equal(systemDisk.allowed, false);
  assert.ok(systemDisk.reasons.includes("ruang-disk-sistem-tidak-cukup"));
});

void test("cache policy menolak konfigurasi dan entri tidak valid", () => {
  assert.throws(
    () =>
      planCacheEviction({
        config: { ...cacheConfig, totalQuotaGiB: 300 },
        entries: [],
        capacity: { modelDiskFreeBytes: 300 * GIB },
      }),
    /Jumlah kuota kelas/,
  );
  assert.throws(
    () =>
      planCacheEviction({
        config: cacheConfig,
        entries: [
          { key: "a", class: "models", sizeBytes: 1, lastUsedAt: 1 },
          { key: "a", class: "npm", sizeBytes: 1, lastUsedAt: 2 },
        ],
        capacity: { modelDiskFreeBytes: 300 * GIB },
      }),
    /duplikat/,
  );
  assert.throws(
    () =>
      planCacheEviction({
        config: cacheConfig,
        entries: [{ key: "a", class: "unknown", sizeBytes: 1, lastUsedAt: 1 }],
        capacity: { modelDiskFreeBytes: 300 * GIB },
      }),
    /tidak dikenal/,
  );
});

void test("bukti cleanup mendukung format supervisor dan envelope bertanda tangan", () => {
  const secret = CLEANUP_SECRET;
  const expected = {
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    candidateSha: SHA_B,
    expectedMainSha: SHA_A,
    correlationId: CORRELATION,
  };
  const supervisor = verifyCleanupEvidence({
    envelope: supervisorCleanup(secret),
    secret,
    expected,
  });
  assert.equal(supervisor.format, "supervisor");
  assert.equal(supervisor.remainingCount, 0);
  const tamperedSupervisor = supervisorCleanup(secret);
  tamperedSupervisor.residue = ["container:x"];
  assert.throws(
    () => verifyCleanupEvidence({ envelope: tamperedSupervisor, secret, expected }),
    /HMAC|residu/,
  );
  const envelope = signedCleanup(secret);
  assert.equal(verifySignedEvidence(envelope, secret)["kind"], "cleanup");
  const verified = verifyCleanupEvidence({ envelope, secret, expected });
  assert.equal(verified.format, "envelope");
  assert.throws(
    () => verifyCleanupEvidence({ envelope: signedCleanup("wrong"), secret, expected }),
    /Tanda tangan/,
  );
  assert.throws(
    () =>
      verifyCleanupEvidence({
        envelope: signedCleanup(secret),
        secret,
        expected: { ...expected, runId: 101 },
      }),
    /runId/,
  );
  assert.throws(
    () =>
      verifyCleanupEvidence({
        envelope: supervisorCleanup(secret, { residue: ["volume:res"] }),
        secret,
        expected,
      }),
    /residu/,
  );
  assert.throws(
    () =>
      verifyCleanupEvidence({
        envelope: supervisorCleanup(secret, { ok: false }),
        secret,
        expected,
      }),
    /kegagalan/,
  );
  assert.throws(
    () =>
      verifyCleanupEvidence({
        envelope: signedCleanup(secret, {
          inventoryOverrides: { runnerRegistrationRemoved: false },
        }),
        secret,
        expected,
      }),
    /runner JIT/,
  );
});

void test("manifest inventaris, bukti finalizer, dan ikatan identitas lengkapnya diverifikasi", () => {
  const manifest = createInventoryManifest([
    "container:abc",
    { kind: "directory", id: "/srv/run" },
  ]);
  assert.equal(manifest.count, 2);
  assert.equal(verifyInventoryManifest(manifest).digest, manifest.digest);
  assert.throws(() => createInventoryManifest(["dir:/srv/run", "dir:/srv/run"]), /duplikat/);
  assert.throws(() => verifyInventoryManifest({ ...manifest, digest: "0".repeat(64) }), /Digest/);
  const cleanup = makeSignedCleanup();
  const finalizer = createFinalizerEvidence({
    cleanupEnvelope: cleanup,
    secret: CLEANUP_SECRET,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    expectedMainSha: SHA_A,
    candidateSha: SHA_B,
    correlationId: CORRELATION,
    mode: "warm",
    promotionEnabled: true,
    jobId: JOB_ID,
    runnerId: RUNNER_ID,
    stagingEvidence: validStagingEvidence(),
    inventory: ["dir:/srv/run", "container:abc"],
  });
  const verified = verifyFinalizerEvidence({
    evidence: finalizer,
    expected: {
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      runId: RUN_ID,
      runAttempt: RUN_ATTEMPT,
      expectedMainSha: SHA_A,
      candidateSha: SHA_B,
      correlationId: CORRELATION,
      mode: "warm",
      promotionEnabled: true,
      jobId: JOB_ID,
      runnerId: RUNNER_ID,
    },
    cleanupEnvelope: cleanup,
    secret: CLEANUP_SECRET,
    stageEvidence: validStagingEvidence(),
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.jobId, JOB_ID);
  assert.equal(verified.runnerId, RUNNER_ID);
  assert.equal(verified.inventoryManifest.count, 2);
  assert.throws(
    () => verifyFinalizerEvidence({ evidence: finalizer, expected: { ...verified, jobId: 1 } }),
    /jobId/,
  );
  assert.throws(
    () =>
      verifyFinalizerEvidence({
        evidence: { ...finalizer, runnerRegistrationRemoved: false },
        expected: { ...verified, jobId: JOB_ID },
      }),
    /runner JIT/,
  );
  assert.throws(
    () =>
      verifyFinalizerEvidence({
        evidence: { ...finalizer, inventoryManifest: { ...manifest, digest: "1".repeat(64) } },
        expected: { ...verified, jobId: JOB_ID },
      }),
    /inventaris/,
  );
  assert.throws(
    () =>
      verifyFinalizerEvidence({
        evidence: finalizer,
        expected: { ...verified, jobId: JOB_ID },
        cleanupEnvelope: makeSignedCleanup(CLEANUP_SECRET, { cleanupAttempt: 2 }),
      }),
    /Digest bukti cleanup/,
  );
});

void test("verifyRunEvidence mensyaratkan cakupan target, pemeriksaan, model, sanitasi, dan identitas repo", () => {
  const config = requiredChecksConfig();
  const expected = {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    candidateSha: SHA_B,
    expectedMainSha: SHA_A,
    correlationId: CORRELATION,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    mode: "warm",
  };
  const result = verifyRunEvidence(validStagingEvidence(), expected, config);
  assert.equal(result.verified, true);
  assert.equal(result.targets.length, 2);
  assert.equal(result.checks.length, 9);
  assert.throws(
    () => verifyRunEvidence(validStagingEvidence({ repositoryId: 99 }), expected, config),
    /repositoryId/,
  );
  assert.throws(
    () => verifyRunEvidence(validStagingEvidence({ publicWorkflowRunId: 200 }), expected, config),
    /dua run lama/,
  );
  const firstBuild = validStagingEvidence().build.actual[0];
  assert.ok(firstBuild);
  assert.throws(
    () =>
      verifyRunEvidence(
        validStagingEvidence({
          build: {
            expectedTargets: ["target-a", "target-b"],
            actual: [firstBuild],
          },
        }),
        expected,
        config,
      ),
    /Target build hilang/,
  );
  assert.throws(() => verifyBuildCoverage({ expectedTargets: ["a"], actualTargets: [] }), /kosong/);
  assert.throws(
    () =>
      verifyBuildCoverage({
        expectedTargets: ["a"],
        actualTargets: [
          {
            ...firstBuild,
            target: "a",
            runningImageDigest: `sha256:${"f".repeat(64)}`,
          },
        ],
      }),
    /berbeda/,
  );
  assert.throws(
    () =>
      verifyBuildCoverage({
        expectedTargets: ["a"],
        actualTargets: [{ ...firstBuild, target: "a", trivyPassed: false }],
      }),
    /Trivy/,
  );
  const heavyTarget = "systems/ai-plane/mineru/Dockerfile|final|linux/amd64";
  const heavyEntry = {
    ...firstBuild,
    target: heavyTarget,
    trivyPassed: false,
    trivyStatus: "skipped-heavy",
    trivyReason: "target berat dikecualikan dari Trivy",
    trivyRecordedAt: new Date().toISOString(),
  };
  const heavyCoverage = verifyBuildCoverage({
    expectedTargets: [heavyTarget],
    actualTargets: [heavyEntry],
  });
  assert.equal(heavyCoverage.length, 1);
  assert.throws(
    () =>
      verifyBuildCoverage({
        expectedTargets: ["target-a"],
        actualTargets: [{ ...heavyEntry, target: "target-a" }],
      }),
    /allowlist/,
  );
  assert.throws(
    () =>
      verifyBuildCoverage({
        expectedTargets: [heavyTarget],
        actualTargets: [{ ...heavyEntry, trivyPassed: true }],
      }),
    /tidak boleh diklaim lulus/,
  );
  const heavyEvidence = validStagingEvidence({
    build: { expectedTargets: [heavyTarget], actual: [heavyEntry] },
  });
  const heavyVerified = verifyRunEvidence(heavyEvidence, expected, config);
  assert.deepEqual(heavyVerified.trivyExclusions, [heavyTarget]);
  assert.throws(
    () =>
      verifyCheckResults({
        requiredChecks: ["a", "b"],
        results: [
          { name: "a", status: "success" },
          { name: "b", status: "skipped" },
        ],
      }),
    /tidak sukses/,
  );
  assert.throws(
    () => verifyRunEvidence(validStagingEvidence({ sanitized: false }), expected, config),
    /tersanitasi/,
  );
  assert.throws(
    () => verifyRunEvidence(validStagingEvidence({ candidateSha: SHA_A }), expected, config),
    /candidateSha/,
  );
  const hostOllama = validStagingEvidence().ollama;
  assert.throws(() => {
    verifyOllamaHostEvidence({ ...hostOllama, mode: "local" });
  }, /wajib host/);
  assert.throws(() => {
    verifyOllamaHostEvidence({ ...hostOllama, baseUrl: "http://ollama:11434" });
  }, /host-only/);
  assert.throws(() => {
    verifyOllamaHostEvidence({
      ...hostOllama,
      models: hostOllama.models.map((entry) => ({
        ...entry,
        actualDigest: "f".repeat(64),
      })),
    });
  }, /tidak cocok/);
});

void test("evaluatePromotionGate lulus hanya saat bukti run, staging, finalizer, dan Git cocok", () => {
  const secret = CLEANUP_SECRET;
  const cleanupEnvelope = makeSignedCleanup(secret);
  const finalizerEvidence = validFinalizerEvidence({ secret, cleanupEnvelope });
  const input = {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    expectedMainSha: SHA_A,
    candidateSha: SHA_B,
    correlationId: CORRELATION,
    promotionEnabled: true,
    mode: "warm",
    runEvidence: validRunEvidence(),
    stagingEvidence: validStagingEvidence(),
    stagingConfig: requiredChecksConfig(),
    finalizerEvidence,
    cleanupEvidence: cleanupEnvelope,
    current: {
      mainSha: SHA_A,
      stagingSha: SHA_B,
      mainIsAncestorOfCandidate: true,
      candidateIsAncestorOfStaging: true,
    },
  };
  const summary = evaluatePromotionGate(input);
  assert.equal(summary.ok, true);
  assert.equal(summary.targetMainSha, SHA_B);
  assert.equal(summary.targetCount, 2);
  assert.equal(summary.checkCount, 9);
  assert.equal(summary.jobId, JOB_ID);
  assert.equal(summary.inventoryDigest, finalizerEvidence.inventoryManifest.digest);
  assert.throws(
    () => evaluatePromotionGate({ ...input, promotionEnabled: false }),
    /tidak diaktifkan/,
  );
  assert.throws(
    () => evaluatePromotionGate({ ...input, candidateSha: SHA_A }),
    /Tidak ada perubahan/,
  );
  assert.throws(() => evaluatePromotionGate({ ...input, mode: "cold" }), /cold|Mode/);
  assert.throws(
    () => evaluatePromotionGate({ ...input, finalizerEvidence: undefined }),
    /finalizer/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        current: { ...input.current, mainSha: "d".repeat(40) },
      }),
    /main berubah/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        current: { ...input.current, candidateIsAncestorOfStaging: false },
      }),
    /bukan leluhur staging/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        runEvidence: {
          kind: "public-run-evidence",
          version: 1,
        },
      }),
    /Jenis bukti run/,
  );
  const baseRunEvidence = validRunEvidence();
  const optionalSkipped = evaluatePromotionGate({
    ...input,
    runEvidence: {
      ...baseRunEvidence,
      jobCount: baseRunEvidence.jobCount + 1,
      jobs: [
        ...baseRunEvidence.jobs,
        {
          id: 900,
          name: "ephemeral-staging / recover-provision",
          conclusion: "skipped",
        },
      ],
    },
  });
  assert.equal(optionalSkipped.ok, true);
  assert.equal(optionalSkipped.runJobCount, baseRunEvidence.jobCount + 1);
  const neutralOptional = evaluatePromotionGate({
    ...input,
    runEvidence: {
      ...baseRunEvidence,
      jobCount: baseRunEvidence.jobCount + 1,
      jobs: [
        ...baseRunEvidence.jobs,
        { id: 901, name: "ephemeral-staging / optional", conclusion: "neutral" },
      ],
    },
  });
  assert.equal(neutralOptional.ok, true);
  const runningOptional = evaluatePromotionGate({
    ...input,
    runEvidence: {
      ...baseRunEvidence,
      jobCount: baseRunEvidence.jobCount + 1,
      jobs: [
        ...baseRunEvidence.jobs,
        {
          id: 902,
          name: "ephemeral-staging / optional",
          conclusion: null,
        },
      ],
    },
  });
  assert.equal(runningOptional.ok, true);
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        runEvidence: validRunEvidence({
          jobs: baseRunEvidence.jobs.map((job, index) =>
            index === 0 ? { ...job, conclusion: "skipped" } : job,
          ),
        }),
      }),
    /Job wajib.*tidak sukses/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        runEvidence: validRunEvidence({
          jobCount: baseRunEvidence.jobCount - 1,
          expectedJobCount: baseRunEvidence.expectedJobCount - 1,
          jobs: baseRunEvidence.jobs.slice(0, -1),
        }),
      }),
    /Jumlah job wajib/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        runEvidence: validRunEvidence({
          jobs: [
            ...baseRunEvidence.jobs.slice(0, -1),
            { id: 903, name: "ephemeral-staging / optional", conclusion: "success" },
          ],
        }),
      }),
    /Job wajib hilang/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        runEvidence: {
          ...baseRunEvidence,
          jobCount: baseRunEvidence.jobCount + 1,
          jobs: [
            ...baseRunEvidence.jobs,
            { id: 904, name: "ephemeral-staging / optional", conclusion: "failure" },
          ],
        },
      }),
    /Job tambahan.*tidak sukses/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        runEvidence: {
          ...baseRunEvidence,
          jobCount: baseRunEvidence.jobCount + 1,
          jobs: [...baseRunEvidence.jobs, { id: 905, name: "ephemeral-staging / optional" }],
        },
      }),
    /tidak dikenal/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        stagingEvidence: validStagingEvidence({ checks: [] }),
      }),
    /kosong/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        cleanupEvidence: makeSignedCleanup(secret, { cleanupAttempt: 2 }),
      }),
    /Digest bukti cleanup/,
  );
  assert.throws(
    () =>
      evaluatePromotionGate({
        ...input,
        finalizerEvidence: { ...finalizerEvidence, runnerId: 0 },
      }),
    /runnerId/,
  );
});

void test("isolasi compose menolak socket, mount liar, cache writable, dan nama tetap", () => {
  assert.equal(
    validateBindMount(
      {
        source: "/home/faishal/.gemastik/runs/100-1/config/a",
        target: "/app/cfg",
        readOnly: false,
      },
      hostPolicy,
    ).scope,
    "run",
  );
  assert.equal(
    validateBindMount(
      {
        source: "/mnt/model-storage/gemastik-1004/cache/models/x",
        target: "/models",
        readOnly: true,
      },
      hostPolicy,
    ).scope,
    "cache",
  );
  assert.throws(
    () =>
      validateBindMount(
        {
          source: "/mnt/model-storage/gemastik-1004/cache/models/x",
          target: "/models",
          readOnly: false,
        },
        hostPolicy,
      ),
    /baca-saja/,
  );
  assert.throws(
    () =>
      validateBindMount(
        { source: "/var/run/docker.sock", target: "/var/run/docker.sock", readOnly: true },
        hostPolicy,
      ),
    /Socket Docker/,
  );
  assert.throws(
    () =>
      validateBindMount(
        { source: "/root/.ssh/id_rsa", target: "/key", readOnly: true },
        hostPolicy,
      ),
    /SSH/,
  );
  assert.throws(
    () =>
      validateBindMount(
        { source: "/srv/production/data", target: "/data", readOnly: true },
        hostPolicy,
      ),
    /terlarang/,
  );
  assert.throws(
    () =>
      validateBindMount({ source: "/tmp/unapproved", target: "/tmp", readOnly: true }, hostPolicy),
    /di luar ruang run/,
  );
  assert.equal(validateResourceName("gemastik-100-1_default", "100-1"), "gemastik-100-1_default");
  assert.throws(() => validateResourceName("gemastik_default", "100-1"), /tetap produksi/);
  assert.throws(() => validateResourceName("other_name", "100-1"), /ID run unik/);
  const compose = {
    name: "gemastik-100-1",
    services: {
      api: {
        container_name: "gemastik-100-1-api",
        volumes: [
          "/home/faishal/.gemastik/runs/100-1/config/a:/app/a:ro",
          "/mnt/model-storage/gemastik-1004/cache/models:/models:ro",
        ],
      },
    },
    volumes: { data: { name: "gemastik-100-1_data" } },
  };
  const result = validateComposeIsolation({ config: compose, runKey: "100-1", policy: hostPolicy });
  assert.equal(result.serviceCount, 1);
  assert.equal(result.mounts.length, 2);
  assert.throws(
    () =>
      validateComposeIsolation({
        config: { ...compose, services: { api: { privileged: true } } },
        runKey: "100-1",
        policy: hostPolicy,
      }),
    /privileged/,
  );
  assert.throws(
    () =>
      validateComposeIsolation({
        config: { ...compose, services: { api: { network_mode: "host" } } },
        runKey: "100-1",
        policy: hostPolicy,
      }),
    /host network/,
  );
  assert.throws(
    () =>
      validateComposeIsolation({
        config: { ...compose, volumes: { data: { name: "gemastik_default" } } },
        runKey: "100-1",
        policy: hostPolicy,
      }),
    /nama resource|tetap produksi|ID run/,
  );
});

void test("validateWorkflowInputs memvalidasi identitas repo/run/attempt/SHA dan menolak kontrak lama", () => {
  const base = {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    runId: String(RUN_ID),
    runAttempt: String(RUN_ATTEMPT),
    candidateSha: SHA_B,
    expectedMainSha: SHA_A,
    mode: "warm",
    promotionEnabled: "false",
  };
  const ok = validateWorkflowInputs(base);
  assert.equal(ok.runId, RUN_ID);
  assert.equal(ok.repositoryId, REPOSITORY_ID);
  assert.equal(ok.correlationId, CORRELATION);
  assert.equal("publicWorkflowRunId" in ok, false);
  assert.throws(
    () => validateWorkflowInputs({ ...base, publicWorkflowRunId: "200" }),
    /dua run lama/,
  );
  assert.throws(
    () => validateWorkflowInputs({ ...base, repositoryId: undefined }),
    /repository_id/,
  );
  assert.throws(() => validateWorkflowInputs({ ...base, repository: "evil/repo" }), /profil/);
  assert.throws(
    () => validateWorkflowInputs({ ...base, mode: "cold", promotionEnabled: "true" }),
    /Mode cold/,
  );
  assert.throws(
    () =>
      validateWorkflowInputs({
        ...base,
        candidateSha: SHA_A,
        expectedMainSha: SHA_A,
        promotionEnabled: "true",
      }),
    /tidak boleh benar/,
  );
  assert.throws(
    () => validateWorkflowInputs({ ...base, correlationId: "salah-korelasi" }),
    /tidak cocok/,
  );
  assert.throws(
    () =>
      validateRepositoryIdentity(
        { repository: REPOSITORY, repositoryId: REPOSITORY_ID },
        { expectedRepositoryId: 99 },
      ),
    /ID repo tidak cocok/,
  );
});

void test("validatePrivilegedContext menolak PR, fork, tag, pemanggil lain, dan metadata tidak lengkap", () => {
  const context = {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    ref: "refs/heads/main",
    refProtected: true,
    workflowRef: `${REPOSITORY}/.github/workflows/nightly.yml@refs/heads/main`,
    sha: SHA_A,
    expectedMainSha: SHA_A,
    eventName: "schedule",
    actor: { id: 42, login: "ci[bot]" },
    triggeringActor: { id: 42, login: "ci[bot]" },
  };
  const policy = { allowedActorIds: [42], allowedActorLogins: ["ci[bot]"] };
  assert.equal(validatePrivilegedContext(context, policy).repositoryId, REPOSITORY_ID);
  assert.throws(
    () => validatePrivilegedContext({ ...context, ref: "refs/heads/staging" }, policy),
    /refs\/heads\/main/,
  );
  assert.throws(
    () => validatePrivilegedContext({ ...context, ref: "refs/tags/main" }, policy),
    /refs\/heads\/main/,
  );
  assert.throws(
    () => validatePrivilegedContext({ ...context, refProtected: false }, policy),
    /terlindungi/,
  );
  assert.throws(() => validatePrivilegedContext({ ...context, sha: SHA_B }, policy), /github\.sha/);
  assert.throws(
    () =>
      validatePrivilegedContext(
        { ...context, workflowRef: `${REPOSITORY}/.github/workflows/other.yml@refs/heads/main` },
        policy,
      ),
    /workflow_ref/,
  );
  assert.throws(
    () => validatePrivilegedContext({ ...context, eventName: "pull_request" }, policy),
    /tidak diizinkan|pull request/,
  );
  assert.throws(
    () => validatePrivilegedContext({ ...context, eventName: "pull_request_target" }, policy),
    /tidak diizinkan|pull request/,
  );
  assert.throws(
    () => validatePrivilegedContext({ ...context, eventName: "push" }, policy),
    /tidak diizinkan/,
  );
  assert.throws(() => validatePrivilegedContext({ ...context, fork: true }, policy), /Fork/);
  assert.throws(
    () => validatePrivilegedContext({ ...context, pullRequest: {} }, policy),
    /Pull request/,
  );
  assert.throws(
    () => validatePrivilegedContext({ ...context, headRepository: "evil/fork" }, policy),
    /Head repo/,
  );
  assert.throws(
    () => validatePrivilegedContext({ ...context, actor: { id: 99, login: "other" } }, policy),
    /Aktor/,
  );
  assert.throws(() => validatePrivilegedContext({ ...context, actor: undefined }, policy), /actor/);
});
