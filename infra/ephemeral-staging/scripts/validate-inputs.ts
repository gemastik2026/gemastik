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

const ALLOWED_EVENTS: readonly string[] = ["schedule", "workflow_dispatch"];
const EXPECTED_CALLER_WORKFLOW = ".github/workflows/nightly.yml";

export interface WorkflowContextInput {
  repository?: unknown;
  repositoryId?: unknown;
  expectedRepository?: unknown;
  expectedRepositoryId?: unknown;
  ref?: unknown;
  refProtected?: unknown;
  refType?: unknown;
  workflowRef?: unknown;
  expectedWorkflowRef?: unknown;
  eventName?: unknown;
  fork?: unknown;
  pullRequest?: unknown;
  pullRequestTarget?: unknown;
  headRepository?: unknown;
  sha?: unknown;
  expectedMainSha?: unknown;
  runAttempt?: unknown;
  actorId?: unknown;
  actorLogin?: unknown;
  triggeringActorId?: unknown;
  triggeringActorLogin?: unknown;
  allowedActorIds?: unknown;
  allowedActorLogins?: unknown;
}

export interface WorkflowContextResult {
  repository: string;
  repositoryId: number;
  ref: string;
  refProtected: boolean;
  workflowRef: string;
  eventName: string;
  sha: string;
  expectedMainSha: string;
  runAttempt: number;
  actor: { id: number; login: string };
  triggeringActor: { id: number; login: string };
}

export interface WorkflowInputsInput {
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  candidateSha?: unknown;
  expectedMainSha?: unknown;
  correlationId?: unknown;
  mode?: unknown;
  promotionEnabled?: unknown;
  contract?: RunContract | undefined;
  publicWorkflowRunId?: unknown;
  requirePublicWorkflowRunId?: unknown;
  publicRunAttempt?: unknown;
}

export interface WorkflowInputsResult {
  repository: string;
  repositoryId: number;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  runId: number;
  runAttempt: number;
  mode: "warm" | "cold";
  promotionEnabled: boolean;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function describeUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  return "object";
}

function parseList(value: unknown): string[] {
  if (value === undefined || value === null || value === "") return [];
  if (isUnknownArray(value)) {
    return value.map((entry) => requireString(entry, "daftar aktor"));
  }
  if (typeof value !== "string") fail("daftar aktor tidak valid");
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function validateWorkflowContext(input: WorkflowContextInput): WorkflowContextResult {
  const repository = requireRepository(input.repository, "repository");
  const repositoryId = requirePositiveInteger(input.repositoryId, "repository_id");
  const expectedRepository = requireRepository(input.expectedRepository, "expected_repository");
  if (repository !== expectedRepository) {
    fail(`Repository tidak diizinkan: ${repository} (diharapkan ${expectedRepository})`);
  }
  const expectedRepositoryId = requirePositiveInteger(
    input.expectedRepositoryId,
    "expected_repository_id",
  );
  if (repositoryId !== expectedRepositoryId) {
    fail(
      `ID repository tidak cocok: ${String(repositoryId)} (diharapkan ${String(expectedRepositoryId)})`,
    );
  }
  const ref = requireString(input.ref, "ref");
  if (ref !== "refs/heads/main") {
    fail(`Workflow tepercaya wajib berjalan pada refs/heads/main: ${ref}`);
  }
  const refProtected = requireBoolean(input.refProtected, "ref_protected");
  if (!refProtected) fail("Ref workflow utama wajib terlindungi");
  if (input.refType !== undefined && input.refType !== "branch") {
    fail(`Ref workflow wajib berupa branch, bukan ${describeUnknown(input.refType)}`);
  }
  const workflowRef = requireString(input.workflowRef, "workflow_ref");
  const expectedWorkflowRef = requireString(
    input.expectedWorkflowRef ?? `${repository}/${EXPECTED_CALLER_WORKFLOW}@refs/heads/main`,
    "expected_workflow_ref",
  );
  if (workflowRef !== expectedWorkflowRef) {
    fail(`workflow_ref harus menunjuk pemanggil nightly main: ${workflowRef}`);
  }
  const eventName = requireString(input.eventName, "event_name");
  if (!ALLOWED_EVENTS.includes(eventName)) {
    fail(`Event tidak diizinkan untuk workflow tepercaya: ${eventName}`);
  }
  if (
    input.fork === true ||
    (input.pullRequest !== undefined && input.pullRequest !== null) ||
    (input.pullRequestTarget !== undefined && input.pullRequestTarget !== null)
  ) {
    fail("PR, fork, dan pull_request_target ditolak");
  }
  if (
    input.headRepository !== undefined &&
    input.headRepository !== null &&
    input.headRepository !== repository
  ) {
    fail(`Head repository bukan repository target: ${describeUnknown(input.headRepository)}`);
  }
  const sha = requireSha(input.sha, "github_sha");
  const expectedMainSha = requireSha(input.expectedMainSha, "expected_main_sha");
  if (sha !== expectedMainSha) {
    fail(`github.sha ${sha} tidak sama dengan M ${expectedMainSha}`);
  }
  const runAttempt = requirePositiveInteger(input.runAttempt, "run_attempt");
  const actorId = requirePositiveInteger(input.actorId, "actor_id");
  const actorLogin = requireString(input.actorLogin, "actor_login");
  const triggeringActorId = requirePositiveInteger(input.triggeringActorId, "triggering_actor_id");
  const triggeringActorLogin = requireString(input.triggeringActorLogin, "triggering_actor_login");
  const allowedActorIds = parseList(input.allowedActorIds).map((entry) =>
    requirePositiveInteger(entry, "allowed_actor_id"),
  );
  const allowedActorLogins = parseList(input.allowedActorLogins).map((entry) =>
    requireString(entry, "allowed_actor_login"),
  );
  if (allowedActorIds.length === 0 && allowedActorLogins.length === 0) {
    fail("Daftar aktor yang diizinkan wajib tersedia");
  }
  const actorAllowed = (id: number, login: string): boolean =>
    (allowedActorIds.length > 0 && allowedActorIds.includes(id)) ||
    (allowedActorLogins.length > 0 && allowedActorLogins.includes(login));
  if (!actorAllowed(actorId, actorLogin)) {
    fail(`Aktor workflow tidak diizinkan: ${actorLogin} (${String(actorId)})`);
  }
  if (runAttempt > 1 || eventName === "workflow_dispatch") {
    if (!actorAllowed(triggeringActorId, triggeringActorLogin)) {
      fail(
        `Pemicu ulang manual tidak diizinkan: ${triggeringActorLogin} (${String(triggeringActorId)})`,
      );
    }
  }
  return {
    repository,
    repositoryId,
    ref,
    refProtected,
    workflowRef,
    eventName,
    sha,
    expectedMainSha,
    runAttempt,
    actor: { id: actorId, login: actorLogin },
    triggeringActor: { id: triggeringActorId, login: triggeringActorLogin },
  };
}

export function validateWorkflowInputs(input: WorkflowInputsInput): WorkflowInputsResult {
  if (
    input.publicWorkflowRunId !== undefined ||
    input.requirePublicWorkflowRunId !== undefined ||
    input.publicRunAttempt !== undefined
  ) {
    fail("Kontrak dua run lama tidak didukung; gunakan identitas satu run");
  }
  const contract = input.contract ?? loadRunContract();
  const repository = requireRepository(input.repository, "repository");
  if (!contract.allowedRepositories.includes(repository)) {
    fail(`Repository ${repository} di luar profil yang diizinkan`);
  }
  const repositoryId = requirePositiveInteger(input.repositoryId, "repository_id");
  if (
    contract.allowedRepositoryIds.length > 0 &&
    !contract.allowedRepositoryIds.includes(repositoryId)
  ) {
    fail("ID repository di luar profil yang diizinkan");
  }
  const runId = requirePositiveInteger(input.runId, "run_id");
  const runAttempt = requirePositiveInteger(input.runAttempt, "run_attempt");
  const candidateSha = requireSha(input.candidateSha, "candidate_sha");
  const expectedMainSha = requireSha(input.expectedMainSha, "expected_main_sha");
  const derivedCorrelation = deriveCorrelationId({ repository, repositoryId, runId, runAttempt });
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
  const mode = requireChoice(input.mode ?? "warm", ["warm", "cold"], "mode");
  const promotionEnabled = requireBoolean(input.promotionEnabled ?? false, "promotion_enabled");
  if (promotionEnabled && mode === "cold") {
    fail("Mode cold tidak boleh digunakan untuk promosi");
  }
  if (promotionEnabled && candidateSha === expectedMainSha) {
    fail("promotion_enabled tidak boleh benar saat candidate_sha sama dengan expected_main_sha");
  }
  return {
    repository,
    repositoryId,
    candidateSha,
    expectedMainSha,
    correlationId,
    runId,
    runAttempt,
    mode,
    promotionEnabled,
  };
}

function hasContextArgs(args: ReadonlyMap<string, string | true>): boolean {
  return [
    "repository",
    "repository-id",
    "expected-repository",
    "expected-repository-id",
    "workflow-ref",
    "ref",
    "ref-protected",
    "event",
    "sha",
    "expected-sha",
    "actor-id",
    "actor-login",
    "triggering-actor-id",
    "triggering-actor-login",
    "allowed-actor-ids",
    "allowed-actor-logins",
    "validate-context",
  ].some((key) => args.has(key));
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (
    args.has("public-workflow-run-id") ||
    args.has("require-public-workflow-run-id") ||
    args.has("public-run-attempt")
  ) {
    fail("Argumen kontrak dua run lama tidak didukung");
  }
  const contextOnly = optionalArg(args, "context-only") === "true";
  const runAttempt = requireArg(args, "run-attempt");
  let inputs: WorkflowInputsResult | null = null;
  if (!contextOnly) {
    inputs = validateWorkflowInputs({
      repository: requireArg(args, "repository"),
      repositoryId: requireArg(args, "repository-id"),
      candidateSha: requireArg(args, "candidate-sha"),
      expectedMainSha: requireArg(args, "expected-main-sha"),
      correlationId: optionalArg(args, "correlation-id"),
      runId: optionalArg(args, "run-id") ?? process.env["GITHUB_RUN_ID"],
      runAttempt,
      mode: optionalArg(args, "mode") ?? "warm",
      promotionEnabled: optionalArg(args, "promotion-enabled") ?? "false",
    });
  }
  let context: WorkflowContextResult | null = null;
  if (hasContextArgs(args)) {
    const contextSha = requireArg(args, "sha");
    const expectedSha = requireArg(args, "expected-sha");
    context = validateWorkflowContext({
      repository: requireArg(args, "repository"),
      repositoryId: requireArg(args, "repository-id"),
      expectedRepository: requireArg(args, "expected-repository"),
      expectedRepositoryId: requireArg(args, "expected-repository-id"),
      ref: requireArg(args, "ref"),
      refProtected: requireArg(args, "ref-protected"),
      refType: optionalArg(args, "ref-type"),
      workflowRef: requireArg(args, "workflow-ref"),
      expectedWorkflowRef: optionalArg(args, "expected-workflow-ref"),
      eventName: requireArg(args, "event"),
      sha: contextSha,
      expectedMainSha: expectedSha,
      headRepository: optionalArg(args, "head-repository"),
      runAttempt,
      actorId: requireArg(args, "actor-id"),
      actorLogin: requireArg(args, "actor-login"),
      triggeringActorId: requireArg(args, "triggering-actor-id"),
      triggeringActorLogin: requireArg(args, "triggering-actor-login"),
      allowedActorIds: optionalArg(args, "allowed-actor-ids"),
      allowedActorLogins: optionalArg(args, "allowed-actor-logins"),
    });
    if (inputs !== null && context.expectedMainSha !== inputs.expectedMainSha) {
      fail("expected_main_sha tidak konsisten antara konteks dan input workflow");
    }
  }
  const result = { ...(inputs ?? {}), context };
  appendGithubOutputs(optionalArg(args, "github-output"), {
    ...(inputs === null
      ? {}
      : {
          candidate_sha: inputs.candidateSha,
          expected_main_sha: inputs.expectedMainSha,
          correlation_id: inputs.correlationId,
          run_id: inputs.runId,
          run_attempt: inputs.runAttempt,
          mode: inputs.mode,
          promotion_enabled: inputs.promotionEnabled,
          repository: inputs.repository,
          repository_id: inputs.repositoryId,
        }),
    repository: context?.repository ?? "",
    repository_id: context?.repositoryId ?? "",
  });
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`[validate-inputs] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
