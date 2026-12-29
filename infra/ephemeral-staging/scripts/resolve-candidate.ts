import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  appendGithubOutputs,
  deriveCorrelationId,
  fail,
  jsonOutput,
  optionalArg,
  parseArgs,
  requireArg,
  requireBoolean,
  requireChoice,
  requireCorrelationId,
  requirePositiveInteger,
  requireRepository,
  requireSha,
  requireString,
} from "./lib/contracts.ts";
import { loadRunContract } from "./lib/identity.ts";
import type { RunContract } from "./lib/identity.ts";

export { deriveCorrelationId };

export interface ResolveCandidateInput {
  repoDir?: unknown;
  mainSha?: unknown;
  stagingSha?: unknown;
  mode?: unknown;
  promotion?: unknown;
  manual?: unknown;
  candidateSha?: unknown;
  correlationId?: unknown;
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  expectedRepository?: unknown;
  expectedRepositoryId?: unknown;
  contract?: RunContract | undefined;
}

interface RunManifestBase {
  kind: "run-manifest";
  schemaVersion: 1;
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  runKey: string;
  mainSha: string;
  expectedMainSha: string;
  stagingSha: string;
  candidateSha: string;
  m: string;
  s: string;
  correlationId: string;
  mode: "warm" | "cold";
  manual: boolean;
  promotionRequested: boolean;
}

export interface ResolveCandidateResult extends RunManifestBase {
  ok: true;
  promotionEnabled: boolean;
  shouldRun: boolean;
  reason:
    "no-changes" | "manual-cache-test-no-promotion" | "candidate-override-no-promotion" | "ok";
  testOnly: boolean;
}

interface IdentityContext {
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
}

function git(repoDir: string, args: readonly string[], allowFailure = false) {
  const result = spawnSync("git", ["-C", repoDir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) fail(`Git tidak dapat dijalankan: ${result.error.message}`);
  if (!allowFailure && result.status !== 0) {
    fail(`Perintah git gagal: ${args.join(" ")}`);
  }
  return result;
}

function requireCommit(repoDir: string, sha: string, label: string): void {
  const result = git(repoDir, ["cat-file", "-e", sha + "^{commit}"], true);
  if (result.status !== 0) fail(`Objek commit ${label} tidak ditemukan: ${sha}`);
}

function isAncestor(repoDir: string, ancestor: string, descendant: string): boolean {
  const result = git(repoDir, ["merge-base", "--is-ancestor", ancestor, descendant], true);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  fail(`Pemeriksaan leluhur Git gagal untuk ${ancestor} dan ${descendant}`);
}

function validateIdentityContext(input: ResolveCandidateInput): IdentityContext {
  const contract = input.contract ?? loadRunContract();
  const repository = requireRepository(input.repository, "repository");
  if (!contract.allowedRepositories.includes(repository)) {
    fail(`Repository ${repository} tidak termasuk profil yang diizinkan`);
  }
  const repositoryId = requirePositiveInteger(input.repositoryId, "repository_id");
  if (
    contract.allowedRepositoryIds.length > 0 &&
    !contract.allowedRepositoryIds.includes(repositoryId)
  ) {
    fail("ID repository tidak termasuk profil yang diizinkan");
  }
  const runId = requirePositiveInteger(input.runId, "run_id");
  const runAttempt = requirePositiveInteger(input.runAttempt, "run_attempt");
  return { repository, repositoryId, runId, runAttempt };
}

export function resolveCandidate(input: ResolveCandidateInput): ResolveCandidateResult {
  const repoDir = requireString(input.repoDir, "repo_dir");
  const mainSha = requireSha(input.mainSha, "main_sha");
  const stagingSha = requireSha(input.stagingSha, "staging_sha");
  const mode = requireChoice(input.mode ?? "warm", ["warm", "cold"], "mode");
  const promotion = requireBoolean(input.promotion, "promotion");
  const manual = requireBoolean(input.manual, "manual");
  if (promotion && mode === "cold") {
    fail("Mode cold tidak boleh digunakan untuk promosi");
  }
  const identityContext = validateIdentityContext(input);
  const derivedCorrelation = deriveCorrelationId(identityContext);
  let correlationId = derivedCorrelation;
  if (
    input.correlationId !== undefined &&
    input.correlationId !== "" &&
    input.correlationId !== null
  ) {
    correlationId = requireCorrelationId(input.correlationId);
    if (correlationId !== derivedCorrelation) {
      fail("correlation_id tidak cocok dengan identitas repo, run, dan percobaan");
    }
  }

  requireCommit(repoDir, mainSha, "main_sha");
  requireCommit(repoDir, stagingSha, "staging_sha");

  let candidateSha = stagingSha;
  let candidateOverride = false;
  if (input.candidateSha !== undefined && input.candidateSha !== "") {
    const override = requireSha(input.candidateSha, "candidate_sha");
    requireCommit(repoDir, override, "candidate_sha");
    if (override !== stagingSha) {
      candidateOverride = true;
      if (!manual) fail("candidate_sha hanya boleh ditentukan pada workflow_dispatch");
      if (promotion) fail("pengujian ulang candidate_sha wajib menonaktifkan promosi");
      if (!isAncestor(repoDir, mainSha, override)) {
        fail("candidate_sha bukan keturunan main_sha; rekonsiliasi melalui PR diperlukan");
      }
      if (!isAncestor(repoDir, override, stagingSha)) {
        fail("candidate_sha bukan leluhur staging_sha");
      }
      candidateSha = override;
    }
  }

  const base: RunManifestBase = {
    kind: "run-manifest",
    schemaVersion: 1,
    ...identityContext,
    runKey: `${String(identityContext.runId)}-${String(identityContext.runAttempt)}`,
    mainSha,
    expectedMainSha: mainSha,
    stagingSha,
    candidateSha,
    m: mainSha,
    s: candidateSha,
    correlationId,
    mode,
    manual,
    promotionRequested: promotion,
  };

  if (candidateSha === mainSha) {
    if (!manual || promotion) {
      return {
        ok: true,
        ...base,
        promotionEnabled: false,
        shouldRun: false,
        reason: "no-changes",
        testOnly: false,
      };
    }
    if (!isAncestor(repoDir, mainSha, candidateSha)) {
      fail("main_sha bukan leluhur candidate_sha");
    }
    return {
      ok: true,
      ...base,
      promotionEnabled: false,
      shouldRun: true,
      reason: "manual-cache-test-no-promotion",
      testOnly: true,
    };
  }

  if (!isAncestor(repoDir, mainSha, candidateSha)) {
    fail(
      `Riwayat main_sha ${mainSha} dan staging_sha ${candidateSha} menyimpang; rekonsiliasi melalui PR diperlukan`,
    );
  }

  if (promotion && candidateSha !== stagingSha) {
    fail("promosi hanya berlaku untuk staging_sha yang sedang dikunci");
  }

  const overrideOnly = candidateOverride || candidateSha !== stagingSha;
  return {
    ok: true,
    ...base,
    promotionEnabled: promotion && mode === "warm" && !overrideOnly,
    shouldRun: true,
    reason: overrideOnly ? "candidate-override-no-promotion" : "ok",
    testOnly: overrideOnly,
  };
}

export function buildRunIdentityRecord(result: ResolveCandidateResult): ResolveCandidateResult {
  requireRepository(result.repository, "repository");
  requirePositiveInteger(result.repositoryId, "repository_id");
  return { ...result };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const result = resolveCandidate({
    repoDir: requireArg(args, "repo-dir"),
    mainSha: requireArg(args, "main-sha"),
    stagingSha: requireArg(args, "staging-sha"),
    candidateSha: optionalArg(args, "candidate-sha"),
    correlationId: optionalArg(args, "correlation-id"),
    mode: optionalArg(args, "mode") ?? "warm",
    promotion: requireArg(args, "promotion"),
    manual: requireArg(args, "manual"),
    repository: requireArg(args, "repository"),
    repositoryId: requireArg(args, "repository-id"),
    expectedRepository: optionalArg(args, "expected-repository"),
    expectedRepositoryId: optionalArg(args, "expected-repository-id"),
    runId: requireArg(args, "run-id"),
    runAttempt: requireArg(args, "run-attempt"),
  });
  if (
    optionalArg(args, "expected-repository") !== undefined &&
    result.repository !== optionalArg(args, "expected-repository")
  ) {
    fail("Repository tidak cocok dengan profil yang dipasang");
  }
  if (
    optionalArg(args, "expected-repository-id") !== undefined &&
    String(result.repositoryId) !== optionalArg(args, "expected-repository-id")
  ) {
    fail("ID repository tidak cocok dengan profil yang dipasang");
  }
  const outputFile = optionalArg(args, "output");
  if (outputFile) writeFileSync(outputFile, `${JSON.stringify(result, null, 2)}\n`);
  const identityOutput = optionalArg(args, "identity-output");
  if (identityOutput) {
    writeFileSync(identityOutput, `${JSON.stringify(buildRunIdentityRecord(result), null, 2)}\n`);
  }
  appendGithubOutputs(optionalArg(args, "github-output"), {
    should_run: result.shouldRun,
    main_sha: result.m,
    staging_sha: result.stagingSha,
    candidate_sha: result.s,
    correlation_id: result.correlationId,
    mode: result.mode,
    promotion_enabled: result.promotionEnabled,
    test_only: result.testOnly,
    reason: result.reason,
    repository: result.repository,
    repository_id: result.repositoryId,
    run_id: result.runId,
    run_attempt: result.runAttempt,
  });
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`[resolve-candidate] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
