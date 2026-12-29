import { writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  appendGithubOutputs,
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  readJsonFile,
  requireArray,
  requirePositiveInteger,
  requireRepository,
  requireStrictPositiveInteger,
  requireString,
} from "./lib/contracts.ts";

export interface RunnerLabelInput {
  runId?: unknown;
  runAttempt?: unknown;
  nonce?: unknown;
}

export interface RunnerRequestResult {
  repository: string;
  repositoryId: number | null;
  protectedBranch: string;
  workflowPath: string;
  event: string;
  ref: string;
  runId: number;
  runAttempt: number;
  jobId: number;
  label: string;
}

export interface ControllerIsolationInput {
  controllerRoot?: unknown;
  candidateRoot?: unknown;
  requestedPath?: unknown;
}

export interface ControllerIsolationResult {
  controllerRoot: string;
  candidateRoot: string;
  requestedPath: string | null;
}

function repositoryName(value: unknown, label: string): string {
  if (typeof value === "string") return requireRepository(value, label);
  if (isRecord(value)) {
    return requireRepository(value["fullName"] ?? value["full_name"] ?? value["name"], label);
  }
  fail(`${label} wajib berupa owner/repo`);
}

function recordValue(record: Record<string, unknown>, camel: string, snake: string): unknown {
  if (record[camel] !== undefined) return record[camel];
  return record[snake];
}

export function deriveRunnerLabel({ runId, runAttempt, nonce }: RunnerLabelInput): string {
  const run = requirePositiveInteger(runId, "run_id");
  const attempt = requirePositiveInteger(runAttempt, "run_attempt");
  const salt = requireString(nonce, "nonce");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(salt)) fail("nonce label runner tidak valid");
  const label = `gemastik-ephemeral-${String(run)}-${String(attempt)}-${salt}`;
  if (label.length > 100) fail("Label runner melebihi 100 karakter");
  return label;
}

export function validateRunnerRequest(
  requestInput: unknown,
  policyInput: unknown,
): RunnerRequestResult {
  const request = isRecord(requestInput) ? requestInput : fail("Permintaan runner tidak valid");
  const policy = isRecord(policyInput) ? policyInput : fail("Kebijakan runner tidak valid");
  const repository = requireRepository(
    policy["repository"] ?? policy["expectedRepository"],
    "policy.repository",
  );
  const expectedRepositoryIdRaw =
    policy["repositoryId"] ?? policy["expectedRepositoryId"] ?? policy["expected_repository_id"];
  const expectedRepositoryId =
    expectedRepositoryIdRaw === undefined || expectedRepositoryIdRaw === null
      ? null
      : requirePositiveInteger(expectedRepositoryIdRaw, "policy.repositoryId");
  const protectedBranch = requireString(policy["protectedBranch"], "policy.protectedBranch");
  if (!protectedBranch.startsWith("refs/heads/")) fail("Cabang terlindungi harus refs/heads/...");
  const allowedWorkflows = requireArray(policy["allowedWorkflowPaths"], "allowedWorkflowPaths").map(
    (entry) => requireString(entry, "allowedWorkflowPath"),
  );
  if (allowedWorkflows.length === 0) fail("Daftar workflow yang diizinkan kosong");
  for (const workflowPath of allowedWorkflows) {
    if (
      !/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(workflowPath) ||
      workflowPath.includes("..")
    ) {
      fail(`Path workflow tidak diizinkan: ${workflowPath}`);
    }
  }
  const allowedEvents = requireArray(
    policy["allowedEvents"] ?? ["schedule", "workflow_dispatch"],
    "allowedEvents",
  ).map((entry) => requireString(entry, "allowedEvent"));
  const requestRepository = repositoryName(
    recordValue(request, "repository", "repository_full_name") ?? request["repository"],
    "request.repository",
  );
  if (requestRepository !== repository) fail("Permintaan runner berasal dari repo lain");
  let requestRepositoryId: number | null = null;
  const rawRepoId = recordValue(request, "repositoryId", "repository_id");
  if (rawRepoId !== undefined && rawRepoId !== null) {
    requestRepositoryId = requirePositiveInteger(rawRepoId, "request.repositoryId");
  } else if (expectedRepositoryId !== null) {
    fail("request.repositoryId wajib tersedia");
  }
  if (
    expectedRepositoryId !== null &&
    (requestRepositoryId === null || requestRepositoryId !== expectedRepositoryId)
  ) {
    fail("ID repo permintaan runner tidak cocok");
  }
  const rawHead = recordValue(request, "headRepository", "head_repository");
  if (rawHead !== undefined && rawHead !== null) {
    const headRepository = repositoryName(rawHead, "request.headRepository");
    if (headRepository !== repository) fail("Permintaan runner berasal dari fork");
    if (isRecord(rawHead) && rawHead["id"] !== undefined) {
      const headId = requirePositiveInteger(rawHead["id"], "request.headRepository.id");
      if (requestRepositoryId !== null && headId !== requestRepositoryId) {
        fail("ID head repo permintaan runner tidak cocok");
      }
    }
  }
  const rawHeadId = recordValue(request, "headRepositoryId", "head_repository_id");
  if (rawHeadId !== undefined && rawHeadId !== null) {
    const headId = requirePositiveInteger(rawHeadId, "request.headRepositoryId");
    if (requestRepositoryId !== null && headId !== requestRepositoryId) {
      fail("ID head repo permintaan runner tidak cocok");
    }
  }
  if (request["fork"] === true) fail("Permintaan runner dari fork ditolak");
  if (
    recordValue(request, "pullRequest", "pull_request") !== undefined &&
    recordValue(request, "pullRequest", "pull_request") !== null
  ) {
    fail("Permintaan runner dari pull request ditolak");
  }
  if (
    recordValue(request, "pullRequestTarget", "pull_request_target") !== undefined &&
    recordValue(request, "pullRequestTarget", "pull_request_target") !== null
  ) {
    fail("Permintaan runner dari pull_request_target ditolak");
  }
  const event = requireString(
    recordValue(request, "event", "event_name") ?? request["event"],
    "request.event",
  );
  if (event === "pull_request" || event === "pull_request_target") {
    fail("Event pull request tidak boleh meminta runner");
  }
  if (!allowedEvents.includes(event)) fail(`Event tidak diizinkan meminta runner: ${event}`);
  const ref = requireString(request["ref"], "request.ref");
  if (ref !== protectedBranch) fail("Permintaan runner hanya boleh dari cabang terlindungi");
  const headRef = recordValue(request, "headRef", "head_ref");
  if (headRef !== undefined && headRef !== null && headRef !== "") {
    if (typeof headRef !== "string" || !ref.endsWith(`/${headRef}`)) {
      fail("headRef permintaan runner tidak sah");
    }
  }
  const workflowRef = requireString(
    recordValue(request, "workflowRef", "workflow_ref"),
    "request.workflowRef",
  );
  const expectedPrefix = `${repository}/`;
  if (!workflowRef.startsWith(expectedPrefix)) fail("workflowRef bukan milik repo target");
  const refIndex = workflowRef.lastIndexOf("@");
  if (refIndex <= expectedPrefix.length) fail("workflowRef tidak memuat ref");
  const workflowPathFromRef = workflowRef.slice(expectedPrefix.length, refIndex);
  const workflowRefName = workflowRef.slice(refIndex + 1);
  if (workflowRefName !== protectedBranch) {
    fail("workflowRef tidak berasal dari cabang terlindungi");
  }
  if (!allowedWorkflows.includes(workflowPathFromRef)) {
    fail(`Workflow tidak dikenal untuk permintaan runner: ${workflowPathFromRef}`);
  }
  const workflowPathRaw = recordValue(request, "workflowPath", "workflow_path");
  if (workflowPathRaw !== undefined) {
    const workflowPath = requireString(workflowPathRaw, "request.workflowPath");
    if (workflowPath !== workflowPathFromRef) fail("workflowPath tidak cocok dengan workflowRef");
  }
  const expectedRunId = requirePositiveInteger(
    policy["expectedRunId"] ?? policy["runId"],
    "expectedRunId",
  );
  const runId = requirePositiveInteger(recordValue(request, "runId", "run_id"), "request.runId");
  if (runId !== expectedRunId) fail("runId permintaan runner tidak cocok");
  const expectedAttempt = requirePositiveInteger(
    policy["expectedRunAttempt"] ?? policy["runAttempt"],
    "expectedRunAttempt",
  );
  const runAttempt = requirePositiveInteger(
    recordValue(request, "runAttempt", "run_attempt"),
    "request.runAttempt",
  );
  if (runAttempt !== expectedAttempt) fail("runAttempt permintaan runner tidak cocok");
  const expectedJobRaw = policy["expectedJobId"] ?? policy["jobId"] ?? policy["expected_job_id"];
  const expectedJobId = requirePositiveInteger(expectedJobRaw, "expectedJobId");
  const jobId = requireStrictPositiveInteger(
    recordValue(request, "jobId", "job_id"),
    "request.jobId",
  );
  if (jobId !== expectedJobId) fail("jobId permintaan runner tidak cocok");
  const expectedLabel = requireString(policy["expectedLabel"] ?? policy["label"], "expectedLabel");
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(expectedLabel)) fail("expectedLabel tidak valid");
  const labelsRaw =
    request["labels"] ?? (typeof request["label"] === "string" ? [request["label"]] : null);
  const labels = requireArray(labelsRaw, "request.labels").map((entry) =>
    requireString(entry, "request.labels"),
  );
  if (new Set(labels).size !== labels.length) fail("Label permintaan runner duplikat");
  const matching = labels.filter((label) => label === expectedLabel);
  if (matching.length !== 1) fail("Label unik runner tidak cocok");
  return {
    repository,
    repositoryId: requestRepositoryId,
    protectedBranch,
    workflowPath: workflowPathFromRef,
    event,
    ref,
    runId,
    runAttempt,
    jobId,
    label: expectedLabel,
  };
}

export function assertControllerIsolation({
  controllerRoot,
  candidateRoot,
  requestedPath,
}: ControllerIsolationInput): ControllerIsolationResult {
  const controller = resolve(requireString(controllerRoot, "controllerRoot"));
  const candidate = resolve(requireString(candidateRoot, "candidateRoot"));
  if (controller === candidate) fail("Direktori pengendali dan kandidat harus terpisah");
  const controllerInCandidate = relative(candidate, controller);
  if (
    controllerInCandidate === "" ||
    (!controllerInCandidate.startsWith("..") && !isAbsolute(controllerInCandidate))
  ) {
    fail("Direktori pengendali tidak boleh berada di dalam direktori kandidat");
  }
  const candidateInController = relative(controller, candidate);
  if (
    candidateInController === "" ||
    (!candidateInController.startsWith("..") && !isAbsolute(candidateInController))
  ) {
    fail("Direktori kandidat tidak boleh berada di dalam direktori pengendali");
  }
  const requested =
    requestedPath === undefined ? null : resolve(requireString(requestedPath, "requestedPath"));
  if (requested !== null) {
    const requestedFromController = relative(controller, requested);
    if (
      requestedFromController === "" ||
      requestedFromController.startsWith("..") ||
      isAbsolute(requestedFromController)
    ) {
      fail("Kode yang diminta harus berada di direktori pengendali");
    }
    const requestedFromCandidate = relative(candidate, requested);
    if (
      requestedFromCandidate === "" ||
      (!requestedFromCandidate.startsWith("..") && !isAbsolute(requestedFromCandidate))
    ) {
      fail("Kode pengendali tidak boleh diambil dari direktori kandidat");
    }
  }
  return { controllerRoot: controller, candidateRoot: candidate, requestedPath: requested };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const requestFile = optionalArg(args, "request");
  if (!requestFile) fail("Argumen --request wajib diisi");
  const request = readJsonFile(requestFile, "permintaan runner");
  const policyFile = optionalArg(args, "policy");
  const allowedEventsArg = optionalArg(args, "allowed-events");
  const policy = policyFile
    ? readJsonFile(policyFile, "kebijakan runner")
    : {
        repository: optionalArg(args, "repository"),
        repositoryId:
          optionalArg(args, "repository-id") ?? optionalArg(args, "expected-repository-id"),
        protectedBranch: optionalArg(args, "protected-branch") ?? "refs/heads/main",
        allowedWorkflowPaths: (optionalArg(args, "allowed-workflows") ?? "")
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean),
        allowedEvents: allowedEventsArg
          ? allowedEventsArg.split(",").map((entry) => entry.trim())
          : undefined,
        expectedRunId: optionalArg(args, "expected-run-id"),
        expectedRunAttempt: optionalArg(args, "expected-run-attempt"),
        expectedJobId: optionalArg(args, "expected-job-id"),
        expectedLabel: optionalArg(args, "expected-label"),
      };
  const result = validateRunnerRequest(request, policy);
  const outputFile = optionalArg(args, "output");
  if (outputFile) writeFileSync(outputFile, `${JSON.stringify(result, null, 2)}\n`);
  appendGithubOutputs(optionalArg(args, "github-output"), {
    runner_allowed: true,
    runner_label: result.label,
    workflow_path: result.workflowPath,
    job_id: result.jobId,
    repository_id: result.repositoryId ?? "",
  });
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`[runner-guard] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
