import { existsSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import process from "node:process";
import {
  appendGithubOutputs,
  deriveCorrelationId,
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  readJsonFile,
  requireArg,
  requireArray,
  requireBoolean,
  requireChoice,
  requireCorrelationId,
  requireHexDigest,
  requirePositiveInteger,
  requireRepository,
  requireSha,
  requireString,
} from "./lib/contracts.ts";
import {
  computeEvidenceDigest,
  verifyFinalizerEvidence,
  verifyInventoryManifest,
  verifyRawCleanupIdentity,
} from "./lib/evidence.ts";
import { loadRunContract, validateRunIdentity } from "./lib/identity.ts";
import type { RunContract } from "./lib/identity.ts";
import { verifyNightlyStatus } from "./verify-nightly-status.ts";
import { verifyRunEvidence } from "./verify-run-evidence.ts";

const defaultStagingConfigFile = fileURLToPath(
  new URL("../config/required-staging-checks.json", import.meta.url),
);
const defaultHookDir = fileURLToPath(new URL("../hooks", import.meta.url));
const defaultContract = loadRunContract();

type InventoryManifest = ReturnType<typeof verifyInventoryManifest>;

interface RunIdentityExpectation {
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  expectedMainSha: string;
  candidateSha: string;
  correlationId: string;
  mode: "warm" | "cold";
}

interface RunIdentityRecordSummary {
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  mainSha: string;
  candidateSha: string;
  correlationId: string;
}

interface RunEvidenceExpectation {
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  expectedMainSha?: unknown;
  candidateSha?: unknown;
  correlationId?: unknown;
  requiredJobs?: unknown;
}

interface RunEvidenceSummary {
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  workflowSha: string;
  candidateSha: string;
  correlationId: string;
  jobCount: number;
  expectedJobCount: number;
  jobIds: number[];
}

interface CleanupVerificationExpectation {
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  candidateSha?: unknown;
  expectedMainSha?: unknown;
  correlationId?: unknown;
}

interface CleanupVerificationSummary {
  kind: "cleanup-verification";
  version: 1;
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  runnerId: number;
  runnerRegistrationRemoved: true;
  evidenceDigest: string;
  cleanupAttempt: number;
  completedAt: string;
  inventoryDigest: string;
  inventoryManifest: InventoryManifest | null;
  verified: true;
}

interface FinalizerSummary {
  jobId: number | null;
  runnerId: number;
  cleanedAt: string;
  cleanupEvidenceDigest: string;
  inventoryDigest: string;
  inventoryManifest: InventoryManifest | null;
}

export interface PromotionGateInput {
  contract?: RunContract | undefined;
  allowedRepositories?: unknown;
  allowedRepositoryIds?: unknown;
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  expectedMainSha?: unknown;
  candidateSha?: unknown;
  correlationId?: unknown;
  promotionEnabled?: unknown;
  mode?: unknown;
  runIdentity?: unknown;
  runEvidence?: unknown;
  runJobsEvidence?: unknown;
  stagingConfig?: unknown;
  stagingEvidence?: unknown;
  finalizerEvidence?: unknown;
  cleanupEvidence?: unknown;
  cleanupSecret?: unknown;
  cleanupVerification?: unknown;
  current?: unknown;
  promotionRequested?: unknown;
  manual?: unknown;
}

export interface PromotionGateSummary {
  ok: true;
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  runKey: string;
  correlationId: string;
  expectedOldMainSha: string;
  targetMainSha: string;
  mode: "warm" | "cold";
  jobId: number | null;
  runnerId: number;
  targetCount: number;
  checkCount: number;
  runJobCount: number;
  cleanupCompletedAt: string;
  cleanupEvidenceDigest: string;
  inventoryDigest: string;
  digests: Record<string, string>;
  pushed?: boolean;
  remoteMainSha?: string;
}

interface GitOptions {
  env?: NodeJS.ProcessEnv | undefined;
  allowFailure?: boolean | undefined;
}

interface GitStateInput {
  bareRepo: string;
  mainRef: string;
  stagingRef: string;
  expectedMainSha: string;
  candidateSha: string;
}

interface GitState {
  mainSha: string;
  stagingSha: string;
  mainIsAncestorOfCandidate: boolean;
  candidateIsAncestorOfStaging: boolean;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function describeUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "object";
}

function verifyRunIdentityRecord(
  recordInput: unknown,
  expected: RunIdentityExpectation,
): RunIdentityRecordSummary {
  const record = isRecord(recordInput) ? recordInput : fail("Rekaman identitas run tidak valid");
  if (record["kind"] !== "run-identity" && record["kind"] !== "run-manifest") {
    fail("Jenis rekaman identitas run tidak cocok");
  }
  if (record["schemaVersion"] !== 1) fail("Versi rekaman identitas run tidak didukung");
  const repository = requireRepository(record["repository"], "runIdentity.repository");
  if (repository !== expected.repository) fail("repository rekaman identitas run tidak cocok");
  const repositoryId = requirePositiveInteger(record["repositoryId"], "runIdentity.repositoryId");
  if (repositoryId !== expected.repositoryId) {
    fail("repositoryId rekaman identitas run tidak cocok");
  }
  const runId = requirePositiveInteger(record["runId"], "runIdentity.runId");
  if (runId !== expected.runId) fail("runId rekaman identitas run tidak cocok");
  const runAttempt = requirePositiveInteger(record["runAttempt"], "runIdentity.runAttempt");
  if (runAttempt !== expected.runAttempt) {
    fail("runAttempt rekaman identitas run tidak cocok");
  }
  const mainSha = requireSha(record["mainSha"] ?? record["expectedMainSha"], "runIdentity.mainSha");
  if (mainSha !== expected.expectedMainSha) {
    fail("mainSha rekaman identitas run tidak cocok");
  }
  const candidateSha = requireSha(
    record["candidateSha"] ?? record["stagingSha"],
    "runIdentity.candidateSha",
  );
  if (candidateSha !== expected.candidateSha) {
    fail("candidateSha rekaman identitas run tidak cocok");
  }
  const correlationId = requireCorrelationId(record["correlationId"]);
  if (correlationId !== expected.correlationId) {
    fail("correlationId rekaman identitas run tidak cocok");
  }
  if (record["mode"] !== expected.mode) fail("mode rekaman identitas run tidak cocok");
  if (record["shouldRun"] !== true) fail("Rekaman identitas run bukan percobaan yang berjalan");
  if (record["promotionEnabled"] !== true) {
    fail("Rekaman identitas run tidak mengaktifkan promosi");
  }
  return { repository, repositoryId, runId, runAttempt, mainSha, candidateSha, correlationId };
}

export function verifyRunResultEvidence(
  evidenceInput: unknown,
  expected: RunEvidenceExpectation,
): RunEvidenceSummary {
  const evidence = isRecord(evidenceInput) ? evidenceInput : fail("Bukti run tidak valid");
  if (evidence["kind"] !== "run-evidence") fail("Jenis bukti run tidak cocok");
  if (evidence["version"] !== 2) fail("Versi bukti run tidak didukung");
  const repository = requireRepository(expected.repository, "repository");
  if (evidence["repository"] !== repository) fail("Repo bukti run tidak cocok");
  const repositoryId = requirePositiveInteger(expected.repositoryId, "repository_id");
  if (requirePositiveInteger(evidence["repositoryId"], "evidence.repositoryId") !== repositoryId) {
    fail("ID repo bukti run tidak cocok");
  }
  const runId = requirePositiveInteger(evidence["runId"] ?? evidence["workflowRunId"], "runId");
  if (runId !== requirePositiveInteger(expected.runId, "run_id")) {
    fail("ID run pada bukti tidak cocok");
  }
  const runAttempt = requirePositiveInteger(evidence["runAttempt"], "runAttempt");
  if (runAttempt !== requirePositiveInteger(expected.runAttempt, "run_attempt")) {
    fail("Percobaan run pada bukti tidak cocok");
  }
  const workflowSha = requireSha(
    evidence["workflowSha"] ?? evidence["expectedMainSha"],
    "run.workflowSha",
  );
  if (workflowSha !== requireSha(expected.expectedMainSha, "expected_main_sha")) {
    fail("SHA workflow bukti run tidak sama dengan expected_main_sha");
  }
  const candidateSha = requireSha(evidence["candidateSha"], "run.candidateSha");
  if (candidateSha !== requireSha(expected.candidateSha, "candidate_sha")) {
    fail("candidate_sha pada bukti run tidak cocok");
  }
  const correlationId = requireCorrelationId(evidence["correlationId"]);
  if (correlationId !== requireCorrelationId(expected.correlationId)) {
    fail("correlation_id pada bukti run tidak cocok");
  }
  if (evidence["conclusion"] !== "success" && evidence["conclusion"] !== "in_progress") {
    fail("Run tidak berkonklusi sukses");
  }
  if (evidence["event"] !== "schedule" && evidence["event"] !== "workflow_dispatch") {
    fail("Event bukti run tidak diizinkan");
  }
  const jobCount = requirePositiveInteger(evidence["jobCount"], "run.jobCount");
  const expectedJobCount = requirePositiveInteger(
    evidence["expectedJobCount"],
    "run.expectedJobCount",
  );
  if (jobCount < expectedJobCount) fail("Jumlah job run kurang dari target wajib");
  const requiredJobs = requireArray(expected.requiredJobs, "required_jobs").map((entry) =>
    requireString(entry, "required_job"),
  );
  if (requiredJobs.length === 0) fail("Daftar job wajib kontrak kosong");
  if (new Set(requiredJobs).size !== requiredJobs.length) {
    fail("Daftar job wajib kontrak duplikat");
  }
  if (expectedJobCount !== requiredJobs.length) {
    fail("Jumlah job wajib pada bukti run tidak cocok");
  }
  const requiredSet = new Set(requiredJobs);
  const jobsRaw = evidence["jobs"];
  if (!isUnknownArray(jobsRaw) || jobsRaw.length !== jobCount) {
    fail("Daftar job bukti run tidak lengkap");
  }
  const jobs = jobsRaw;
  const names = new Set<string>();
  const ids = new Set<number>();
  const succeededRequired = new Set<string>();
  const badConclusions = new Set([
    "failure",
    "cancelled",
    "timed_out",
    "action_required",
    "startup_failure",
    "stale",
  ]);
  for (const job of jobs) {
    if (!isRecord(job)) fail("Entri job bukti run tidak valid");
    const id = requirePositiveInteger(job["id"], "run.job.id");
    if (ids.has(id)) fail(`ID job duplikat pada bukti: ${String(id)}`);
    ids.add(id);
    const name = requireString(job["name"], "run.job.name");
    if (names.has(name)) fail(`Job run duplikat pada bukti: ${name}`);
    names.add(name);
    const conclusion = job["conclusion"];
    if (requiredSet.has(name)) {
      if (conclusion !== "success") {
        const conclusionText = describeUnknown(conclusion);
        fail(`Job wajib pada bukti run tidak sukses: ${name} (${conclusionText})`);
      }
      succeededRequired.add(name);
      continue;
    }
    if (
      conclusion === "success" ||
      conclusion === "neutral" ||
      conclusion === "skipped" ||
      conclusion === null ||
      conclusion === "in_progress"
    ) {
      continue;
    }
    const conclusionText = describeUnknown(conclusion);
    if (badConclusions.has(conclusionText)) {
      fail(`Job tambahan pada bukti run tidak sukses: ${name} (${conclusionText})`);
    }
    fail(`Kesimpulan job tambahan tidak dikenal pada bukti: ${name} (${conclusionText})`);
  }
  const missingRequired = requiredJobs.filter((name) => !succeededRequired.has(name));
  if (missingRequired.length > 0) {
    fail(`Job wajib hilang pada bukti run: ${missingRequired.join(", ")}`);
  }
  return {
    repository,
    repositoryId,
    runId,
    runAttempt,
    workflowSha,
    candidateSha,
    correlationId,
    jobCount,
    expectedJobCount,
    jobIds: [...ids],
  };
}

export function verifyCleanupVerificationEvidence({
  verification: verificationInput,
  cleanupEvidence,
  expected,
}: {
  verification?: unknown;
  cleanupEvidence?: unknown;
  expected: CleanupVerificationExpectation;
}): CleanupVerificationSummary {
  const verification = isRecord(verificationInput)
    ? verificationInput
    : fail("Bukti verifikasi cleanup finalizer tidak valid");
  if (verification["kind"] !== "cleanup-verification") {
    fail("Jenis bukti verifikasi cleanup tidak cocok");
  }
  if (verification["version"] !== 1) fail("Versi bukti verifikasi cleanup tidak didukung");
  if (verification["verified"] !== true) fail("Bukti verifikasi cleanup belum terverifikasi");
  const repository = requireRepository(
    verification["repository"] ?? expected.repository,
    "repository",
  );
  if (repository !== requireRepository(expected.repository, "expected.repository")) {
    fail("repository bukti verifikasi cleanup tidak cocok");
  }
  const repositoryId = requirePositiveInteger(
    verification["repositoryId"] ?? expected.repositoryId,
    "repository_id",
  );
  if (repositoryId !== requirePositiveInteger(expected.repositoryId, "expected.repositoryId")) {
    fail("repositoryId bukti verifikasi cleanup tidak cocok");
  }
  const runId = requirePositiveInteger(verification["runId"], "cleanupVerification.runId");
  if (runId !== requirePositiveInteger(expected.runId, "expected.runId")) {
    fail("runId bukti verifikasi cleanup tidak cocok");
  }
  const runAttempt = requirePositiveInteger(
    verification["runAttempt"],
    "cleanupVerification.runAttempt",
  );
  if (runAttempt !== requirePositiveInteger(expected.runAttempt, "expected.runAttempt")) {
    fail("runAttempt bukti verifikasi cleanup tidak cocok");
  }
  const candidateSha = requireSha(verification["candidateSha"], "cleanupVerification.candidateSha");
  if (candidateSha !== requireSha(expected.candidateSha, "expected.candidateSha")) {
    fail("candidateSha bukti verifikasi cleanup tidak cocok");
  }
  const expectedMainSha = requireSha(
    verification["expectedMainSha"],
    "cleanupVerification.expectedMainSha",
  );
  if (expectedMainSha !== requireSha(expected.expectedMainSha, "expected.expectedMainSha")) {
    fail("expectedMainSha bukti verifikasi cleanup tidak cocok");
  }
  const correlationId = requireCorrelationId(verification["correlationId"]);
  if (correlationId !== requireCorrelationId(expected.correlationId)) {
    fail("correlationId bukti verifikasi cleanup tidak cocok");
  }
  const runnerId = requirePositiveInteger(verification["runnerId"], "cleanupVerification.runnerId");
  if (verification["runnerRegistrationRemoved"] !== true) {
    fail("Registrasi runner JIT tidak terbukti dihapus pada verifikasi cleanup");
  }
  const evidenceDigest = requireHexDigest(
    verification["evidenceDigest"],
    "cleanupVerification.evidenceDigest",
  );
  const raw = verifyRawCleanupIdentity(cleanupEvidence, {
    runId,
    runAttempt,
    candidateSha,
    expectedMainSha,
    correlationId,
  });
  if (computeEvidenceDigest(cleanupEvidence) !== evidenceDigest) {
    fail("Digest bukti cleanup tidak cocok dengan verifikasi finalizer");
  }
  const cleanupAttempt = requirePositiveInteger(
    verification["cleanupAttempt"] ?? raw.cleanupAttempt,
    "cleanupVerification.cleanupAttempt",
  );
  if (raw.cleanupAttempt !== cleanupAttempt) {
    fail("cleanupAttempt bukti verifikasi cleanup tidak cocok");
  }
  const completedAt = requireString(
    verification["completedAt"] ?? raw.completedAt,
    "cleanupVerification.completedAt",
  );
  if (!Number.isFinite(Date.parse(completedAt))) fail("Waktu cleanup finalizer tidak valid");
  if (raw.completedAt !== completedAt) {
    fail("Waktu cleanup bukti verifikasi tidak cocok");
  }
  const inventoryDigest = requireHexDigest(
    verification["inventoryDigest"] ?? raw.inventoryDigest,
    "cleanupVerification.inventoryDigest",
  );
  if (raw.inventoryDigest !== inventoryDigest) {
    fail("inventoryDigest bukti verifikasi cleanup tidak cocok");
  }
  let inventoryManifest: InventoryManifest | null = null;
  if (verification["inventoryManifest"] !== undefined) {
    inventoryManifest = verifyInventoryManifest(verification["inventoryManifest"]);
  } else {
    const cleanupManifest = isRecord(cleanupEvidence)
      ? cleanupEvidence["inventoryManifest"]
      : undefined;
    if (cleanupManifest !== undefined) {
      inventoryManifest = verifyInventoryManifest(cleanupManifest);
    } else if (raw.inventoryManifest !== undefined) {
      inventoryManifest = verifyInventoryManifest(raw.inventoryManifest);
    }
  }
  if (inventoryManifest !== null && inventoryManifest.digest !== inventoryDigest) {
    fail("Manifest inventaris tidak cocok dengan inventoryDigest");
  }
  return {
    kind: "cleanup-verification",
    version: 1,
    repository,
    repositoryId,
    runId,
    runAttempt,
    candidateSha,
    expectedMainSha,
    correlationId,
    runnerId,
    runnerRegistrationRemoved: true,
    evidenceDigest,
    cleanupAttempt,
    completedAt,
    inventoryDigest,
    inventoryManifest,
    verified: true,
  };
}

export function evaluatePromotionGate(input: PromotionGateInput): PromotionGateSummary {
  const contract = input.contract ?? defaultContract;
  const baseIdentity = validateRunIdentity(input, {
    ...(input.allowedRepositories !== undefined
      ? { allowedRepositories: input.allowedRepositories }
      : {}),
    allowedRepositories: contract.allowedRepositories,
    allowedRepositoryIds: contract.allowedRepositoryIds,
  });
  const promotionEnabled = requireBoolean(input.promotionEnabled, "promotion_enabled");
  if (!promotionEnabled) fail("Promosi tidak diaktifkan untuk percobaan ini");
  if (baseIdentity.candidateSha === baseIdentity.expectedMainSha) {
    fail("Tidak ada perubahan untuk dipromosikan");
  }
  const mode = requireChoice(input.mode, ["warm", "cold"], "mode");
  if (mode !== baseIdentity.mode) fail("Mode promosi tidak konsisten");
  if (mode === "cold") fail("Mode cold tidak boleh dipromosikan");
  const expectedIdentity = {
    repository: baseIdentity.repository,
    repositoryId: baseIdentity.repositoryId,
    runId: baseIdentity.runId,
    runAttempt: baseIdentity.runAttempt,
    expectedMainSha: baseIdentity.expectedMainSha,
    candidateSha: baseIdentity.candidateSha,
    correlationId: baseIdentity.correlationId,
  };
  if (input.runIdentity !== undefined) {
    verifyRunIdentityRecord(input.runIdentity, {
      ...expectedIdentity,
      mode,
    });
  }
  const runEvidence = input.runEvidence ?? input.runJobsEvidence;
  if (runEvidence === undefined) fail("Bukti run wajib tersedia");
  const runSummary = verifyRunResultEvidence(runEvidence, {
    ...expectedIdentity,
    requiredJobs: contract.requiredJobs,
  });
  const stagingConfig = isRecord(input.stagingConfig)
    ? input.stagingConfig
    : fail("Konfigurasi pemeriksaan staging tidak valid");
  const stagingSummary = verifyRunEvidence(
    input.stagingEvidence,
    {
      ...expectedIdentity,
      mode,
    },
    stagingConfig,
  );
  let finalizerSummary: FinalizerSummary;
  if (input.finalizerEvidence !== undefined) {
    const finalizer = verifyFinalizerEvidence({
      evidence: input.finalizerEvidence,
      expected: {
        ...expectedIdentity,
        mode,
        promotionEnabled: true,
      },
      cleanupEnvelope: input.cleanupEvidence,
      ...(input.cleanupSecret !== undefined ? { secret: input.cleanupSecret } : {}),
      stageEvidence: input.stagingEvidence,
    });
    const expectedTargets = stagingSummary.targets
      .map((entry) => `${entry.target}=${entry.digest}`)
      .sort();
    const finalizerTargets = finalizer.buildResults
      .map((entry) => `${entry.target}=${entry.digest}`)
      .sort();
    if (
      expectedTargets.length !== finalizerTargets.length ||
      expectedTargets.some((entry, index) => entry !== finalizerTargets[index])
    ) {
      fail("Hasil build bukti finalizer tidak cocok dengan bukti staging");
    }
    finalizerSummary = {
      jobId: finalizer.jobId,
      runnerId: finalizer.runnerId,
      cleanedAt: finalizer.cleanedAt,
      cleanupEvidenceDigest: finalizer.cleanupEvidenceDigest,
      inventoryDigest: finalizer.inventoryManifest.digest,
      inventoryManifest: finalizer.inventoryManifest,
    };
  } else if (input.cleanupVerification !== undefined) {
    const verification = verifyCleanupVerificationEvidence({
      verification: input.cleanupVerification,
      cleanupEvidence: input.cleanupEvidence,
      expected: expectedIdentity,
    });
    if (verification.inventoryManifest !== null) {
      verifyInventoryManifest(verification.inventoryManifest);
    }
    finalizerSummary = {
      jobId: null,
      runnerId: verification.runnerId,
      cleanedAt: verification.completedAt,
      cleanupEvidenceDigest: verification.evidenceDigest,
      inventoryDigest: verification.inventoryDigest,
      inventoryManifest: verification.inventoryManifest,
    };
  } else {
    fail("Bukti finalizer atau verifikasi cleanup wajib tersedia");
  }
  const current = isRecord(input.current)
    ? input.current
    : fail("Keadaan Git saat ini tidak valid");
  const currentMain = requireSha(current["mainSha"], "current.mainSha");
  if (currentMain !== baseIdentity.expectedMainSha) {
    fail("main berubah sejak kandidat dikunci; promosi ditolak");
  }
  requireSha(current["stagingSha"], "current.stagingSha");
  if (current["mainIsAncestorOfCandidate"] !== true) {
    fail("expected_main_sha bukan leluhur kandidat");
  }
  if (current["candidateIsAncestorOfStaging"] !== true) {
    fail("kandidat bukan leluhur staging saat ini");
  }
  return {
    ok: true,
    repository: baseIdentity.repository,
    repositoryId: baseIdentity.repositoryId,
    runId: baseIdentity.runId,
    runAttempt: baseIdentity.runAttempt,
    runKey: baseIdentity.runKey,
    correlationId: baseIdentity.correlationId,
    expectedOldMainSha: baseIdentity.expectedMainSha,
    targetMainSha: baseIdentity.candidateSha,
    mode,
    jobId: finalizerSummary.jobId,
    runnerId: finalizerSummary.runnerId,
    targetCount: stagingSummary.targets.length,
    checkCount: stagingSummary.checks.length,
    runJobCount: runSummary.jobCount,
    cleanupCompletedAt: finalizerSummary.cleanedAt,
    cleanupEvidenceDigest: finalizerSummary.cleanupEvidenceDigest,
    inventoryDigest: finalizerSummary.inventoryDigest,
    digests: Object.fromEntries(
      stagingSummary.targets.map((entry): [string, string] => [entry.target, entry.digest]),
    ),
  };
}

function git(bareRepo: string, args: readonly string[], options: GitOptions = {}) {
  const result = spawnSync("git", ["-C", bareRepo, ...args], {
    encoding: "utf8",
    env: options.env ? { ...process.env, ...options.env } : process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) fail(`Git tidak dapat dijalankan: ${result.error.message}`);
  if (!options.allowFailure && result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().slice(0, 500);
    fail(`Perintah git gagal: ${args[0] ?? ""} ${detail}`.trim());
  }
  return result;
}

function readGitState({
  bareRepo,
  mainRef,
  stagingRef,
  expectedMainSha,
  candidateSha,
}: GitStateInput): GitState {
  const mainResult = git(bareRepo, ["rev-parse", "--verify", mainRef + "^{commit}"], {
    allowFailure: true,
  });
  if (mainResult.status !== 0) fail(`Ref main tidak ditemukan: ${mainRef}`);
  const stagingResult = git(bareRepo, ["rev-parse", "--verify", stagingRef + "^{commit}"], {
    allowFailure: true,
  });
  if (stagingResult.status !== 0) fail(`Ref staging tidak ditemukan: ${stagingRef}`);
  const mainSha = mainResult.stdout.trim();
  const stagingSha = stagingResult.stdout.trim();
  const mainAncestor = git(
    bareRepo,
    ["merge-base", "--is-ancestor", expectedMainSha, candidateSha],
    { allowFailure: true },
  );
  const candidateAncestor = git(
    bareRepo,
    ["merge-base", "--is-ancestor", candidateSha, stagingSha],
    { allowFailure: true },
  );
  return {
    mainSha,
    stagingSha,
    mainIsAncestorOfCandidate: mainAncestor.status === 0,
    candidateIsAncestorOfStaging: candidateAncestor.status === 0,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const bareRepo = requireArg(args, "bare-repo");
  const mainRef = optionalArg(args, "main-ref") ?? "refs/heads/main";
  const stagingRef = optionalArg(args, "staging-ref") ?? "refs/heads/staging";
  const repository = requireArg(args, "repository");
  const repositoryId = requireArg(args, "repository-id");
  const expectedMainSha = requireArg(args, "expected-main-sha");
  const candidateSha = requireArg(args, "candidate-sha");
  const runId = requireArg(args, "run-id");
  const runAttempt = requireArg(args, "run-attempt");
  const correlationId =
    optionalArg(args, "correlation-id") ??
    deriveCorrelationId({ repository, repositoryId, runId, runAttempt });
  const promotionEnabled = optionalArg(args, "promotion-enabled") ?? "true";
  const mode = optionalArg(args, "mode") ?? "warm";
  const runIdentityFile = optionalArg(args, "run-identity");
  const runEvidenceFile =
    optionalArg(args, "run-evidence") ?? optionalArg(args, "run-jobs-evidence");
  if (!runEvidenceFile) fail("Argumen --run-evidence atau --run-jobs-evidence wajib diisi");
  const stagingEvidenceFile = requireArg(args, "staging-evidence");
  const finalizerEvidenceFile = optionalArg(args, "finalizer-evidence");
  const cleanupVerificationFile = optionalArg(args, "cleanup-verification");
  const cleanupEvidenceFile = optionalArg(args, "cleanup-evidence");
  if (!finalizerEvidenceFile && !cleanupVerificationFile) {
    fail("Argumen --finalizer-evidence atau --cleanup-verification wajib diisi");
  }
  const stagingConfigFile = optionalArg(args, "staging-config") ?? defaultStagingConfigFile;
  const cleanupSecretEnv = optionalArg(args, "cleanup-secret-env");
  const cleanupSecret =
    cleanupSecretEnv && process.env[cleanupSecretEnv]
      ? requireString(process.env[cleanupSecretEnv], cleanupSecretEnv)
      : undefined;
  const current = readGitState({
    bareRepo,
    mainRef,
    stagingRef,
    expectedMainSha,
    candidateSha,
  });
  const summary = evaluatePromotionGate({
    repository,
    repositoryId,
    runId,
    runAttempt,
    expectedMainSha,
    candidateSha,
    correlationId,
    promotionEnabled,
    mode,
    ...(runIdentityFile
      ? { runIdentity: readJsonFile(runIdentityFile, "rekaman identitas run") }
      : {}),
    runEvidence: readJsonFile(runEvidenceFile, "bukti run"),
    stagingEvidence: readJsonFile(stagingEvidenceFile, "bukti staging"),
    stagingConfig: readJsonFile(stagingConfigFile, "konfigurasi pemeriksaan staging"),
    ...(finalizerEvidenceFile
      ? { finalizerEvidence: readJsonFile(finalizerEvidenceFile, "bukti finalizer") }
      : {}),
    ...(cleanupVerificationFile
      ? { cleanupVerification: readJsonFile(cleanupVerificationFile, "verifikasi cleanup") }
      : {}),
    ...(cleanupEvidenceFile
      ? { cleanupEvidence: readJsonFile(cleanupEvidenceFile, "bukti cleanup") }
      : {}),
    ...(cleanupSecret ? { cleanupSecret } : {}),
    current,
  });
  const executePush = requireBoolean(optionalArg(args, "execute-push") ?? "false", "execute-push");
  if (executePush) {
    if (!runIdentityFile) fail("Argumen --run-identity wajib untuk push promosi");
    const expectedStatusId = requireArg(args, "expected-status-id");
    const expectedPublisherUserId = requireArg(args, "expected-publisher-user-id");
    const expectedTargetUrl = `https://github.com/${summary.repository}/actions/runs/${String(summary.runId)}/attempts/${String(summary.runAttempt)}`;
    await verifyNightlyStatus({
      token: requireString(process.env["GH_TOKEN"], "GH_TOKEN"),
      apiUrl: optionalArg(args, "api-url") ?? "https://api.github.com",
      repository: summary.repository,
      candidateSha: summary.targetMainSha,
      expectedStatusId,
      expectedPublisherUserId,
      expectedTargetUrl,
    });
    const remote = optionalArg(args, "push-remote") ?? "origin";
    const hookDir = optionalArg(args, "hook-dir") ?? defaultHookDir;
    if (!existsSync(resolve(hookDir, "pre-push"))) {
      fail(`Hook pre-push tepercaya tidak ditemukan di ${hookDir}`);
    }
    const pushResult = git(
      bareRepo,
      [
        "-c",
        `core.hooksPath=${resolve(hookDir)}`,
        "push",
        "--no-follow-tags",
        "--porcelain",
        remote,
        `${candidateSha}:refs/heads/main`,
      ],
      {
        env: {
          PROMOTION_EXPECTED_OLD_SHA: expectedMainSha,
          PROMOTION_EXPECTED_NEW_SHA: candidateSha,
          PROMOTION_REMOTE: remote,
        },
        allowFailure: true,
      },
    );
    if (pushResult.status !== 0) {
      const detail = (pushResult.stderr || pushResult.stdout || "").trim().slice(0, 1000);
      fail(`Push promosi ditolak: ${detail}`);
    }
    const remoteMain = git(bareRepo, ["ls-remote", "--exit-code", remote, "refs/heads/main"], {
      allowFailure: true,
    });
    if (remoteMain.status !== 0) fail("Tidak dapat membaca ulang main remote setelah push");
    const remoteSha = (remoteMain.stdout.trim().split(/\s+/)[0] ?? "").toLowerCase();
    if (remoteSha !== candidateSha) {
      fail(`main remote setelah push tidak sama dengan kandidat: ${remoteSha || "kosong"}`);
    }
    summary.pushed = true;
    summary.remoteMainSha = remoteSha;
  }
  const outputFile = optionalArg(args, "output");
  if (outputFile) writeFileSync(outputFile, `${JSON.stringify(summary, null, 2)}\n`);
  appendGithubOutputs(optionalArg(args, "github-output"), {
    promotion_verified: true,
    expected_old_main_sha: summary.expectedOldMainSha,
    target_main_sha: summary.targetMainSha,
    run_id: summary.runId,
    run_attempt: summary.runAttempt,
    promoted: summary.pushed === true,
  });
  jsonOutput(summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(`[promotion-gate] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
