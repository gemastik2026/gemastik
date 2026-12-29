import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import process from "node:process";
import { writeFileSync } from "node:fs";
import {
  appendGithubOutputs,
  fail,
  HEAVY_TRIVY_SKIPPED_TARGETS,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  readJsonFile,
  requireArray,
  requireChoice,
  requireCorrelationId,
  requireHexDigest,
  requirePositiveInteger,
  requireRepository,
  requireSha,
  requireString,
} from "./lib/contracts.ts";

const defaultConfigFile = fileURLToPath(
  new URL("../config/required-staging-checks.json", import.meta.url),
);
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

export interface BuildCoverageEntry {
  target: string;
  digest: string;
  imageId: string;
  platform: string;
}

export interface CheckResultSummary {
  name: string;
  status: "success";
  durationMs: number | null;
}

export interface StagingEvidenceSummary {
  kind: "staging-evidence";
  version: 1;
  repository: string | null;
  repositoryId: number | null;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  runId: number;
  runAttempt: number;
  mode: "warm" | "cold";
  targets: BuildCoverageEntry[];
  checks: CheckResultSummary[];
  trivyExclusions: string[];
  modelCount: number;
  evidenceDigest: null;
  verified: true;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function checkDigest(value: unknown, label: string): string {
  if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) {
    fail(`${label} wajib berupa digest sha256 penuh`);
  }
  return value;
}

export function verifyBuildCoverage({
  expectedTargets,
  actualTargets,
}: {
  expectedTargets?: unknown;
  actualTargets?: unknown;
}): BuildCoverageEntry[] {
  const expected = requireArray(expectedTargets, "expectedTargets").map((entry) =>
    requireString(entry, "expectedTarget"),
  );
  if (expected.length === 0) fail("Inventaris target build yang diharapkan kosong");
  if (new Set(expected).size !== expected.length) fail("Inventaris target build duplikat");
  const actual = requireArray(actualTargets, "actualTargets");
  if (actual.length === 0) fail("Inventaris target build aktual kosong");
  const byTarget = new Map<string, BuildCoverageEntry>();
  for (const entry of actual) {
    if (!isRecord(entry)) fail("Entri target build aktual tidak valid");
    const target = requireString(entry["target"], "target");
    if (byTarget.has(target)) fail(`Target build aktual duplikat: ${target}`);
    const digest = checkDigest(entry["digest"], `digest ${target}`);
    const imageId = checkDigest(entry["imageId"], `imageId ${target}`);
    const platform = requireString(entry["platform"], `platform ${target}`);
    if (entry["inspected"] !== true) fail(`Inspeksi image belum lulus: ${target}`);
    const trivyStatus = entry["trivyStatus"];
    if (trivyStatus === "skipped-heavy") {
      if (!HEAVY_TRIVY_SKIPPED_TARGETS.has(target)) {
        fail(`Penghapusan Trivy hanya diizinkan untuk target berat allowlist: ${target}`);
      }
      if (entry["trivyPassed"] !== false) {
        fail(`Target yang dikecualikan dari Trivy tidak boleh diklaim lulus: ${target}`);
      }
      if (typeof entry["trivyReason"] !== "string" || entry["trivyReason"].trim().length === 0) {
        fail(`Alasan pengecualian Trivy wajib diisi: ${target}`);
      }
      const recordedAt = entry["trivyRecordedAt"];
      if (typeof recordedAt !== "string" || Number.isNaN(Date.parse(recordedAt))) {
        fail(`Waktu pencatatan pengecualian Trivy tidak valid: ${target}`);
      }
    } else {
      if (entry["trivyPassed"] !== true) fail(`Pemindaian Trivy belum lulus: ${target}`);
      if (trivyStatus !== undefined && trivyStatus !== "passed") {
        fail(`Status Trivy tidak dikenal untuk ${target}`);
      }
    }
    const runningImageDigest = checkDigest(
      entry["runningImageDigest"],
      `runningImageDigest ${target}`,
    );
    if (runningImageDigest !== digest) {
      fail(`Image yang berjalan untuk ${target} berbeda dari image hasil build`);
    }
    if (entry["skipped"] === true) fail(`Target build dilewati: ${target}`);
    byTarget.set(target, { target, digest, imageId, platform });
  }
  const missing = expected.filter((target) => !byTarget.has(target));
  const extra = [...byTarget.keys()].filter((target) => !expected.includes(target));
  if (missing.length > 0) fail(`Target build hilang: ${missing.join(", ")}`);
  if (extra.length > 0) fail(`Target build tidak dikenal: ${extra.join(", ")}`);
  return expected.map((target) => {
    const entry = byTarget.get(target);
    if (entry === undefined) fail(`Target build hilang: ${target}`);
    return entry;
  });
}

export function verifyCheckResults({
  requiredChecks,
  results,
}: {
  requiredChecks?: unknown;
  results?: unknown;
}): CheckResultSummary[] {
  const required = requireArray(requiredChecks, "requiredChecks").map((entry) =>
    requireString(entry, "requiredCheck"),
  );
  if (required.length === 0) fail("Daftar pemeriksaan wajib kosong");
  if (new Set(required).size !== required.length) fail("Daftar pemeriksaan wajib duplikat");
  const list = requireArray(results, "results");
  if (list.length === 0) fail("Daftar hasil pemeriksaan kosong");
  const byName = new Map<string, CheckResultSummary>();
  for (const entry of list) {
    if (!isRecord(entry)) fail("Entri hasil pemeriksaan tidak valid");
    const name = requireString(entry["name"], "check.name");
    if (byName.has(name)) fail(`Pemeriksaan duplikat: ${name}`);
    const status = requireString(entry["status"], `check.${name}.status`);
    if (status !== "success") fail(`Pemeriksaan tidak sukses: ${name} (${status})`);
    if (entry["skipped"] === true) fail(`Pemeriksaan dilewati: ${name}`);
    const durationMs = entry["durationMs"];
    let durationValue: number | null = null;
    if (durationMs !== undefined) {
      if (typeof durationMs !== "number" || durationMs < 0) {
        fail(`Durasi pemeriksaan tidak valid: ${name}`);
      }
      durationValue = durationMs;
    }
    byName.set(name, { name, status: "success", durationMs: durationValue });
  }
  const missing = required.filter((name) => !byName.has(name));
  if (missing.length > 0) fail(`Pemeriksaan wajib hilang: ${missing.join(", ")}`);
  return required.map((name) => {
    const entry = byName.get(name);
    if (entry === undefined) fail(`Pemeriksaan wajib hilang: ${name}`);
    return entry;
  });
}

export function verifyOllamaHostEvidence(raw: unknown): void {
  if (!isRecord(raw)) fail("Metadata Ollama host bukti staging tidak tersedia");
  if (raw["mode"] !== "host") fail("Mode Ollama bukti staging wajib host");
  if (raw["baseUrl"] !== "http://host.docker.internal:11434") {
    fail("Base URL Ollama bukti staging wajib host-only");
  }
  if (raw["tagsUrl"] !== "http://127.0.0.1:11434/api/tags") {
    fail("Tags URL Ollama bukti staging wajib loopback host");
  }
  requireString(raw["serverVersion"], "evidence.ollama.serverVersion");
  if (raw["inferenceVerified"] !== true) {
    fail("Inferensi nyata Ollama host belum terverifikasi");
  }
  if (raw["embeddingVerified"] !== true) {
    fail("Embedding nyata Ollama host belum terverifikasi");
  }
  if (!isRecord(raw["containerProbe"])) {
    fail("Probe container Ollama host tidak tersedia");
  }
  const probe = raw["containerProbe"];
  if (probe["reachable"] !== true) fail("Probe container Ollama host belum terjangkau");
  requireString(probe["version"], "evidence.ollama.containerProbe.version");
  if (probe["chatResponded"] !== true) {
    fail("Probe chat container Ollama host belum berhasil");
  }
  requirePositiveInteger(probe["modelCount"], "evidence.ollama.containerProbe.modelCount");
  requirePositiveInteger(
    probe["embeddingDimensions"],
    "evidence.ollama.containerProbe.embeddingDimensions",
  );
  const models = requireArray(raw["models"], "evidence.ollama.models");
  if (models.length === 0) fail("Daftar model Ollama host bukti staging kosong");
  for (const entry of models) {
    if (!isRecord(entry)) fail("Entri model Ollama host bukti staging tidak valid");
    const name = requireString(entry["name"], "evidence.ollama.models.name");
    const expectedDigest = requireHexDigest(
      entry["expectedDigest"],
      `evidence.ollama.models.expectedDigest ${name}`,
    );
    const actualDigest = requireHexDigest(
      entry["actualDigest"],
      `evidence.ollama.models.actualDigest ${name}`,
    );
    const expectedSize = requirePositiveInteger(
      entry["expectedSize"],
      `evidence.ollama.models.expectedSize ${name}`,
    );
    const actualSize = requirePositiveInteger(
      entry["actualSize"],
      `evidence.ollama.models.actualSize ${name}`,
    );
    if (
      entry["matched"] !== true ||
      expectedDigest !== actualDigest ||
      expectedSize !== actualSize
    ) {
      fail(`Model Ollama host tidak cocok dengan lock: ${name}`);
    }
  }
}

export function verifyRunEvidence(
  evidenceInput: unknown,
  expectedInput: unknown,
  configInput: unknown,
): StagingEvidenceSummary {
  const evidence = isRecord(evidenceInput) ? evidenceInput : fail("Bukti staging tidak valid");
  const expected = isRecord(expectedInput) ? expectedInput : fail("Ekspektasi staging tidak valid");
  const config = isRecord(configInput) ? configInput : fail("Konfigurasi pemeriksaan tidak valid");
  if (evidence["kind"] !== "staging-evidence") fail("Jenis bukti bukan staging-evidence");
  if (evidence["version"] !== 1) fail("Versi bukti staging tidak didukung");
  if (
    evidence["publicWorkflowRunId"] !== undefined ||
    evidence["publicRunAttempt"] !== undefined ||
    evidence["public_workflow_run_id"] !== undefined
  ) {
    fail("Bukti staging format dua run lama tidak didukung");
  }
  const checks: ReadonlyArray<readonly [string, (value: unknown, label: string) => string]> = [
    ["candidateSha", requireSha],
    ["expectedMainSha", requireSha],
  ];
  for (const [field, validator] of checks) {
    const actualValue = validator(evidence[field], `evidence.${field}`);
    const expectedValue = validator(expected[field], `expected.${field}`);
    if (actualValue !== expectedValue) fail(`${field} bukti staging tidak cocok`);
  }
  const actualCorrelation = requireCorrelationId(evidence["correlationId"]);
  if (actualCorrelation !== requireCorrelationId(expected["correlationId"])) {
    fail("correlation_id bukti staging tidak cocok");
  }
  const runId = requirePositiveInteger(evidence["runId"], "evidence.runId");
  if (runId !== requirePositiveInteger(expected["runId"], "expected.runId")) {
    fail("runId bukti staging tidak cocok");
  }
  const runAttempt = requirePositiveInteger(evidence["runAttempt"], "evidence.runAttempt");
  if (runAttempt !== requirePositiveInteger(expected["runAttempt"], "expected.runAttempt")) {
    fail("runAttempt bukti staging tidak cocok");
  }
  let repository: string | null = null;
  let repositoryId: number | null = null;
  if (expected["repository"] !== undefined || evidence["repository"] !== undefined) {
    repository = requireRepository(
      evidence["repository"] ?? expected["repository"],
      "evidence.repository",
    );
    if (
      expected["repository"] !== undefined &&
      repository !== requireRepository(expected["repository"], "expected.repository")
    ) {
      fail("repository bukti staging tidak cocok");
    }
    repositoryId = requirePositiveInteger(
      evidence["repositoryId"] ?? expected["repositoryId"],
      "evidence.repositoryId",
    );
    if (
      expected["repositoryId"] !== undefined &&
      repositoryId !== requirePositiveInteger(expected["repositoryId"], "expected.repositoryId")
    ) {
      fail("repositoryId bukti staging tidak cocok");
    }
  }
  const mode = requireChoice(evidence["mode"], ["warm", "cold"], "evidence.mode");
  if (mode !== requireChoice(expected["mode"], ["warm", "cold"], "expected.mode")) {
    fail("mode bukti staging tidak cocok");
  }
  if (config["requireSanitized"] === true && evidence["sanitized"] !== true) {
    fail("Bukti staging belum tersanitasi");
  }
  if (config["requireImageIdentity"] === true && evidence["imageIdentityVerified"] !== true) {
    fail("Identitas image yang berjalan belum terverifikasi");
  }
  const buildRaw = evidence["build"];
  const build = isRecord(buildRaw) ? buildRaw : fail("Data build bukti tidak valid");
  const targets = verifyBuildCoverage({
    expectedTargets: build["expectedTargets"],
    actualTargets: build["actual"],
  });
  const resultsRaw = evidence["checks"] ?? evidence["tests"];
  const checksResult = verifyCheckResults({
    requiredChecks: config["requiredChecks"],
    results: resultsRaw,
  });
  const models = evidence["models"];
  if (!isUnknownArray(models) || models.length === 0) {
    fail("Digest model bukti staging tidak tersedia");
  }
  for (const model of models) {
    if (!isRecord(model)) fail("Entri model tidak valid");
    const modelName = requireString(model["name"], "model.name");
    checkDigest(model["digest"], `model.digest ${modelName}`);
  }
  verifyOllamaHostEvidence(evidence["ollama"]);
  const actualEntries = isUnknownArray(build["actual"]) ? build["actual"] : [];
  return {
    kind: "staging-evidence",
    version: 1,
    repository,
    repositoryId,
    candidateSha: requireSha(evidence["candidateSha"], "evidence.candidateSha"),
    expectedMainSha: requireSha(evidence["expectedMainSha"], "evidence.expectedMainSha"),
    correlationId: requireCorrelationId(evidence["correlationId"]),
    runId,
    runAttempt,
    mode,
    targets,
    checks: checksResult,
    trivyExclusions: targets
      .filter((entry) => {
        const actualEntry = actualEntries.find(
          (item) => isRecord(item) && item["target"] === entry.target,
        );
        return isRecord(actualEntry) && actualEntry["trivyStatus"] === "skipped-heavy";
      })
      .map((entry) => entry.target),
    modelCount: models.length,
    evidenceDigest: null,
    verified: true,
  };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const evidenceFile = optionalArg(args, "evidence");
  if (!evidenceFile) fail("Argumen --evidence wajib diisi");
  const configFile = optionalArg(args, "config") ?? defaultConfigFile;
  const result = verifyRunEvidence(
    readJsonFile(evidenceFile, "bukti staging"),
    {
      repository: optionalArg(args, "repository"),
      repositoryId: optionalArg(args, "repository-id"),
      candidateSha: optionalArg(args, "candidate-sha"),
      expectedMainSha: optionalArg(args, "expected-main-sha"),
      correlationId: optionalArg(args, "correlation-id"),
      runId: optionalArg(args, "run-id"),
      runAttempt: optionalArg(args, "run-attempt"),
      mode: optionalArg(args, "mode"),
    },
    readJsonFile(configFile, "konfigurasi pemeriksaan staging"),
  );
  const outputFile = optionalArg(args, "output");
  if (outputFile) writeFileSync(outputFile, `${JSON.stringify(result, null, 2)}\n`);
  appendGithubOutputs(optionalArg(args, "github-output"), {
    staging_verified: true,
    staging_target_count: result.targets.length,
    staging_check_count: result.checks.length,
  });
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error: unknown) {
    console.error(
      `[verify-run-evidence] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
