import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  appendGithubOutputs,
  deriveCorrelationId,
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  parseJson,
  requireArg,
  requireArray,
  requireBoolean,
  requireChoice,
  requireCorrelationId,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requirePositiveNumber,
  requireRepository,
  requireSha,
  requireStrictPositiveInteger,
  requireString,
} from "./lib/contracts.ts";

const defaultContractFile = fileURLToPath(new URL("../config/run-contract.json", import.meta.url));

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponseLike>;
export type SleepFn = (ms: number) => Promise<void> | void;

export interface RunMetadataExpectedInput {
  runId?: unknown;
  workflowRunId?: unknown;
  repository?: unknown;
  repositoryId?: unknown;
  workflowPath?: unknown;
  expectedMainSha?: unknown;
  mainSha?: unknown;
  runAttempt?: unknown;
  expectedRunAttempt?: unknown;
  correlationId?: unknown;
  allowedActorIds?: unknown;
  allowedActorLogins?: unknown;
}

export interface RunMetadataResult {
  id: number;
  repository: string;
  repositoryId: number;
  workflowPath: string;
  event: "schedule" | "workflow_dispatch";
  headBranch: "main";
  workflowSha: string;
  runAttempt: number;
  runId: number;
  correlationId: string;
  actorId: number;
  actorLogin: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: "success" | null;
}

export interface JobSummary {
  id: number;
  name: string;
  conclusion: unknown;
  htmlUrl: string | null;
}

export interface ExpectedJobsSummary {
  runId: number;
  runAttempt: number;
  jobCount: number;
  expectedJobCount: number;
  jobIds: number[];
  jobs: JobSummary[];
}

export interface RunEvidence {
  kind: "run-evidence";
  version: 2;
  repository: string;
  repositoryId: number;
  workflowPath: string;
  runId: number;
  runAttempt: number;
  workflowSha: string;
  expectedMainSha: string;
  candidateSha: string;
  correlationId: string;
  event: "schedule" | "workflow_dispatch";
  actor: { id: number; login: string };
  conclusion: "success" | "in_progress";
  jobCount: number;
  expectedJobCount: number;
  jobs: JobSummary[];
}

export interface FetchAllRunJobsInput {
  fetchImpl: FetchLike;
  token?: unknown;
  apiUrl?: unknown;
  repository?: unknown;
  workflowRunId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
}

export interface VerifyRunInput {
  fetchImpl?: FetchLike | undefined;
  token?: unknown;
  apiUrl?: unknown;
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  workflowRunId?: unknown;
  runAttempt?: unknown;
  expectedMainSha?: unknown;
  mainSha?: unknown;
  candidateSha?: unknown;
  correlationId?: unknown;
  workflowPath?: unknown;
  allowedActorIds?: unknown;
  allowedActorLogins?: unknown;
  wait?: unknown;
  timeoutSeconds?: unknown;
  pollSeconds?: unknown;
  sleep?: SleepFn | undefined;
  expectedJobs?: unknown;
  expectedJobsFile?: string | undefined;
}

type FetchJsonResult =
  { ok: false; status: number; error: string } | { ok: true; status: number; data: unknown };

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function apiHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function fetchJsonWithStatus(
  fetchImpl: FetchLike,
  url: string,
  token: string,
  label: string,
): Promise<FetchJsonResult> {
  const response = await fetchImpl(url, { headers: apiHeaders(token) });
  const text = await response.text();
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: `${label} gagal dengan status HTTP ${String(response.status)}`,
    };
  }
  return { ok: true, status: response.status, data: parseJson(text, label) };
}

async function fetchJson(
  fetchImpl: FetchLike,
  url: string,
  token: string,
  label: string,
): Promise<unknown> {
  const result = await fetchJsonWithStatus(fetchImpl, url, token, label);
  if (!result.ok) fail(result.error);
  return result.data;
}

function readRepository(record: unknown, label: string): { fullName: string; id: number | null } {
  if (typeof record === "string") return { fullName: requireRepository(record, label), id: null };
  if (!isRecord(record)) fail(`${label} tidak valid`);
  const fullName = requireRepository(
    record["full_name"] ?? record["fullName"] ?? record["name"],
    label,
  );
  const id =
    record["id"] === undefined ? null : requirePositiveInteger(record["id"], `${label}.id`);
  return { fullName, id };
}

function runRepositoryId(runRecord: Record<string, unknown>): unknown {
  const repository = runRecord["repository"];
  return isRecord(repository) ? repository["id"] : undefined;
}

export function verifyRunMetadata(
  run: unknown,
  expected: RunMetadataExpectedInput,
): RunMetadataResult {
  const runRecord = isRecord(run) ? run : fail("Data run tidak valid");
  const expectedRunId = requirePositiveInteger(expected.runId ?? expected.workflowRunId, "run_id");
  const runId = requirePositiveInteger(runRecord["id"], "run.id");
  if (runId !== expectedRunId) fail("ID run tidak cocok");
  const repository = requireRepository(expected.repository, "repository");
  const expectedRepositoryId = requirePositiveInteger(
    expected.repositoryId ?? runRepositoryId(runRecord),
    "repository_id",
  );
  const runRepository = readRepository(runRecord["repository"], "run.repository");
  if (runRepository.fullName !== repository) fail("Repo run tidak cocok");
  if (runRepository.id === null || runRepository.id !== expectedRepositoryId) {
    fail("ID repo run tidak cocok");
  }
  if (Object.hasOwn(runRecord, "head_repository")) {
    const headRepository = readRepository(runRecord["head_repository"], "run.head_repository");
    if (headRepository.fullName !== repository) fail("Repo head run tidak cocok");
    if (headRepository.id === null || headRepository.id !== expectedRepositoryId) {
      fail("ID repo head run tidak cocok");
    }
  }
  const workflowPath = requireString(
    expected.workflowPath ?? ".github/workflows/nightly.yml",
    "workflow_path",
  );
  if (workflowPath !== `.github/workflows/${workflowPath.split("/").at(-1) ?? ""}`) {
    fail("workflow_path wajib berupa berkas di .github/workflows");
  }
  if (runRecord["path"] !== workflowPath) fail("Path workflow run tidak cocok");
  const event = requireChoice(runRecord["event"], ["schedule", "workflow_dispatch"], "run.event");
  if (runRecord["head_branch"] !== "main") fail("Ref run bukan main");
  const expectedMainSha = requireSha(
    expected.expectedMainSha ?? expected.mainSha,
    "expected_main_sha",
  );
  if (runRecord["head_sha"] !== expectedMainSha) {
    fail("SHA workflow run tidak cocok dengan expected_main_sha");
  }
  const expectedAttempt = requirePositiveInteger(expected.runAttempt, "run_attempt");
  const actualAttempt = requirePositiveInteger(runRecord["run_attempt"], "run.attempt");
  if (actualAttempt !== expectedAttempt) fail("Nomor percobaan run tidak cocok");
  const derivedCorrelation = deriveCorrelationId({
    repository,
    repositoryId: expectedRepositoryId,
    runId,
    runAttempt: actualAttempt,
  });
  if (
    expected.correlationId !== undefined &&
    expected.correlationId !== null &&
    expected.correlationId !== ""
  ) {
    if (requireCorrelationId(expected.correlationId) !== derivedCorrelation) {
      fail("correlation_id tidak cocok dengan identitas repo, run, dan percobaan");
    }
  }
  const rawTriggeringActor = runRecord["triggering_actor"];
  const rawActor = runRecord["actor"];
  const actor = isRecord(rawTriggeringActor)
    ? rawTriggeringActor
    : isRecord(rawActor)
      ? rawActor
      : null;
  if (!actor) fail("Identitas pemanggil run tidak tersedia");
  const actorIds = requireArray(expected.allowedActorIds ?? [], "allowedActorIds").map((value) =>
    requirePositiveInteger(value, "allowed_actor_id"),
  );
  const actorLogins = requireArray(expected.allowedActorLogins ?? [], "allowedActorLogins").map(
    (value) => requireString(value, "allowed_actor_login"),
  );
  if (actorIds.length === 0 && actorLogins.length === 0) {
    fail("Daftar identitas pemanggil yang diizinkan wajib diisi");
  }
  const actorId = requirePositiveInteger(actor["id"], "run.actor.id");
  const actorLogin = requireString(actor["login"], "run.actor.login");
  let actorMatches = false;
  if (actorIds.length > 0 && actorIds.includes(actorId)) actorMatches = true;
  if (actorLogins.length > 0 && actorLogins.includes(actorLogin)) actorMatches = true;
  if (!actorMatches) fail("Identitas pemanggil run tidak diizinkan");
  const pullRequests = runRecord["pull_requests"];
  if (isUnknownArray(pullRequests) && pullRequests.length > 0) {
    fail("Run pull request tidak diizinkan");
  }
  const status = requireChoice(
    runRecord["status"],
    ["queued", "in_progress", "completed"],
    "run.status",
  );
  if (status === "completed" && runRecord["conclusion"] !== "success") {
    fail(`Run selesai tanpa sukses: ${String(runRecord["conclusion"])}`);
  }
  return {
    id: runId,
    repository,
    repositoryId: expectedRepositoryId,
    workflowPath,
    event,
    headBranch: "main",
    workflowSha: expectedMainSha,
    runAttempt: actualAttempt,
    runId,
    correlationId: derivedCorrelation,
    actorId,
    actorLogin,
    status,
    conclusion: status === "completed" ? "success" : null,
  };
}

export function verifyExpectedJobs({
  jobs,
  expectedJobs,
  runId,
  runAttempt,
}: {
  jobs?: unknown;
  expectedJobs?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
}): ExpectedJobsSummary {
  const expectedRunId = requirePositiveInteger(runId, "run_id");
  const expectedAttempt = requirePositiveInteger(runAttempt, "run_attempt");
  const list = requireArray(jobs, "jobs");
  if (list.length === 0) fail("Daftar job run kosong");
  const expected = requireArray(expectedJobs, "expected_jobs").map((entry) =>
    typeof entry === "string"
      ? entry
      : isRecord(entry)
        ? requireString(entry["name"], "expected_job.name")
        : fail("Entri job yang diharapkan tidak valid"),
  );
  if (expected.length === 0) fail("Daftar job yang diharapkan kosong");
  if (new Set(expected).size !== expected.length) fail("Daftar job yang diharapkan duplikat");
  const byName = new Map<string, JobSummary>();
  const seenIds = new Set<number>();
  for (const job of list) {
    if (!isRecord(job)) fail("Entri job tidak valid");
    const jobId = requireStrictPositiveInteger(job["id"], "job.id");
    if (seenIds.has(jobId)) fail(`ID job duplikat: ${String(jobId)}`);
    seenIds.add(jobId);
    const jobRunId = requireStrictPositiveInteger(job["run_id"], "job.run_id");
    if (jobRunId !== expectedRunId) fail("Job berasal dari run lain");
    const jobAttempt = requireStrictPositiveInteger(job["run_attempt"], "job.run_attempt");
    if (jobAttempt !== expectedAttempt) fail("Job berasal dari percobaan lain");
    const name = requireString(job["name"], "job.name");
    if (byName.has(name)) fail(`Nama job duplikat: ${name}`);
    const required = expected.includes(name);
    if (required) {
      if (job["status"] !== "completed") fail(`Job belum selesai: ${name}`);
      if (job["conclusion"] !== "success") {
        fail(`Job tidak sukses: ${name} (${String(job["conclusion"])})`);
      }
    } else if (
      job["status"] === "completed" &&
      job["conclusion"] !== "success" &&
      job["conclusion"] !== "neutral" &&
      job["conclusion"] !== "skipped"
    ) {
      fail(`Job tambahan pada run tidak sukses: ${name} (${String(job["conclusion"])})`);
    }
    byName.set(name, {
      id: jobId,
      name,
      conclusion: job["conclusion"],
      htmlUrl: typeof job["html_url"] === "string" ? job["html_url"] : null,
    });
  }
  const missing = expected.filter((name) => !byName.has(name));
  if (missing.length > 0) fail(`Job yang diharapkan hilang: ${missing.join(", ")}`);
  return {
    runId: expectedRunId,
    runAttempt: expectedAttempt,
    jobCount: list.length,
    expectedJobCount: expected.length,
    jobIds: [...seenIds],
    jobs: [...byName.values()],
  };
}

export async function fetchAllRunJobs({
  fetchImpl,
  token,
  apiUrl,
  repository,
  workflowRunId,
  runId,
  runAttempt = 1,
}: FetchAllRunJobsInput): Promise<unknown[]> {
  const apiBase = requireString(apiUrl ?? "https://api.github.com", "api_url").replace(/\/+$/, "");
  const repo = requireRepository(repository, "repository");
  const resolvedRunId = requirePositiveInteger(runId ?? workflowRunId, "run_id");
  const attempt = requirePositiveInteger(runAttempt, "run_attempt");
  const authToken = requireString(token, "token");
  const all: unknown[] = [];
  let totalCount: number | null = null;
  for (let page = 1; page <= 100; page += 1) {
    const url = `${apiBase}/repos/${repo}/actions/runs/${String(resolvedRunId)}/attempts/${String(attempt)}/jobs?filter=all&per_page=100&page=${String(page)}`;
    const payload = await fetchJson(fetchImpl, url, authToken, "pengambilan job run");
    if (!isRecord(payload)) fail("Respons daftar job tidak valid");
    const count = requireNonNegativeInteger(payload["total_count"], "total_count");
    if (totalCount === null) totalCount = count;
    if (count !== totalCount) fail("total_count job berubah saat paginasi");
    const items = requireArray(payload["jobs"], "jobs");
    for (const item of items) all.push(item);
    if (all.length > totalCount) fail("Jumlah job melebihi total_count");
    if (all.length === totalCount) return all;
    if (items.length === 0) fail("Paginasi job berhenti sebelum lengkap");
  }
  fail("Paginasi job melebihi batas");
}

export async function verifyRun(input: VerifyRunInput): Promise<RunEvidence> {
  const fetchImpl: FetchLike | undefined = input.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") fail("fetch tidak tersedia");
  const token = requireString(input.token, "token");
  const apiUrl = requireString(input.apiUrl ?? "https://api.github.com", "api_url").replace(
    /\/+$/,
    "",
  );
  const repository = requireRepository(input.repository, "repository");
  const repositoryId = requirePositiveInteger(input.repositoryId, "repository_id");
  const runId = requirePositiveInteger(input.runId ?? input.workflowRunId, "run_id");
  const runAttempt = requirePositiveInteger(input.runAttempt ?? 1, "run_attempt");
  const expectedMainSha = requireSha(input.expectedMainSha ?? input.mainSha, "expected_main_sha");
  const candidateSha = requireSha(input.candidateSha, "candidate_sha");
  const correlationId =
    input.correlationId === undefined || input.correlationId === null || input.correlationId === ""
      ? deriveCorrelationId({ repository, repositoryId, runId, runAttempt })
      : requireCorrelationId(input.correlationId);
  if (correlationId !== deriveCorrelationId({ repository, repositoryId, runId, runAttempt })) {
    fail("correlation_id tidak cocok dengan identitas repo, run, dan percobaan");
  }
  const expected: RunMetadataExpectedInput = {
    runId,
    repository,
    repositoryId,
    workflowPath: input.workflowPath ?? ".github/workflows/nightly.yml",
    expectedMainSha,
    expectedRunAttempt: runAttempt,
    runAttempt,
    correlationId,
    allowedActorIds: input.allowedActorIds ?? [],
    allowedActorLogins: input.allowedActorLogins ?? [],
  };
  const wait = input.wait === true;
  const timeoutMs = requirePositiveNumber(input.timeoutSeconds ?? 7200, "timeout_seconds") * 1000;
  const pollMs = requirePositiveNumber(input.pollSeconds ?? 10, "poll_seconds") * 1000;
  const sleep: SleepFn =
    input.sleep ??
    ((ms: number) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms)));
  const started = Date.now();
  let metadata: RunMetadataResult | null = null;
  for (;;) {
    const attemptUrl = `${apiUrl}/repos/${repository}/actions/runs/${String(runId)}/attempts/${String(runAttempt)}`;
    let result = await fetchJsonWithStatus(fetchImpl, attemptUrl, token, "pengambilan run");
    if (!result.ok && result.status === 404) {
      result = await fetchJsonWithStatus(
        fetchImpl,
        `${apiUrl}/repos/${repository}/actions/runs/${String(runId)}`,
        token,
        "pengambilan run",
      );
    }
    if (!result.ok) fail(result.error);
    metadata = verifyRunMetadata(result.data, expected);
    if (metadata.runAttempt !== runAttempt) fail("Nomor percobaan run tidak cocok");
    if (metadata.status === "completed" || !wait) break;
    if (Date.now() - started >= timeoutMs) fail("Batas waktu menunggu run terlampaui");
    await sleep(Math.min(pollMs, Math.max(1, timeoutMs - (Date.now() - started))));
  }
  const jobs = await fetchAllRunJobs({
    fetchImpl,
    token,
    apiUrl,
    repository,
    runId,
    runAttempt,
  });
  const expectedJobsFile = input.expectedJobsFile;
  const expectedJobs =
    input.expectedJobs !== undefined
      ? input.expectedJobs
      : expectedJobsFile
        ? loadExpectedJobs(expectedJobsFile)
        : requireArray([], "expected_jobs");
  const jobSummary = verifyExpectedJobs({
    jobs,
    expectedJobs,
    runId,
    runAttempt: metadata.runAttempt,
  });
  return {
    kind: "run-evidence",
    version: 2,
    repository,
    repositoryId,
    workflowPath: metadata.workflowPath,
    runId,
    runAttempt: metadata.runAttempt,
    workflowSha: metadata.workflowSha,
    expectedMainSha,
    candidateSha,
    correlationId: metadata.correlationId,
    event: metadata.event,
    actor: { id: metadata.actorId, login: metadata.actorLogin },
    conclusion: metadata.conclusion ?? "in_progress",
    jobCount: jobSummary.jobCount,
    expectedJobCount: jobSummary.expectedJobCount,
    jobs: jobSummary.jobs,
  };
}

export function verifyPublicRun(input: VerifyRunInput): Promise<RunEvidence> {
  return verifyRun(input);
}

export function loadExpectedJobs(file: string): unknown[] {
  const parsed = parseJson(readFileSync(file, "utf8"), "konfigurasi job run");
  if (isUnknownArray(parsed)) return parsed;
  if (isRecord(parsed) && isUnknownArray(parsed["jobs"])) return parsed["jobs"];
  if (isRecord(parsed) && isUnknownArray(parsed["requiredJobs"])) return parsed["requiredJobs"];
  fail("Konfigurasi job run harus berupa larik, jobs, atau requiredJobs");
}

function parseList(value: string): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const workflowPath = optionalArg(args, "workflow-path") ?? ".github/workflows/nightly.yml";
  const actorIds = parseList(
    optionalArg(args, "allowed-actor-ids") ?? optionalArg(args, "actor-id") ?? "",
  );
  const actorLogins = parseList(
    optionalArg(args, "allowed-actor-logins") ?? optionalArg(args, "actor-login") ?? "",
  );
  const expectedJobsFile = optionalArg(args, "expected-jobs-file") ?? defaultContractFile;
  const evidence = await verifyRun({
    token: requireString(process.env["GH_TOKEN"], "GH_TOKEN"),
    apiUrl: optionalArg(args, "api-url") ?? "https://api.github.com",
    repository: requireArg(args, "repository"),
    repositoryId: requireArg(args, "repository-id"),
    workflowPath,
    runId: requireArg(args, "run-id"),
    runAttempt: optionalArg(args, "run-attempt") ?? "1",
    candidateSha: requireArg(args, "candidate-sha"),
    expectedMainSha: requireArg(args, "expected-main-sha"),
    correlationId: optionalArg(args, "correlation-id"),
    allowedActorIds: actorIds,
    allowedActorLogins: actorLogins,
    expectedJobs: loadExpectedJobs(expectedJobsFile),
    wait: requireBoolean(optionalArg(args, "wait") ?? "false", "wait"),
    timeoutSeconds: optionalArg(args, "timeout-seconds") ?? "7200",
    pollSeconds: optionalArg(args, "poll-seconds") ?? "10",
  });
  const outputFile = optionalArg(args, "output");
  if (outputFile) writeFileSync(outputFile, `${JSON.stringify(evidence, null, 2)}\n`);
  appendGithubOutputs(optionalArg(args, "github-output"), {
    run_id: evidence.runId,
    run_attempt: evidence.runAttempt,
    run_job_count: evidence.jobCount,
    run_verified: true,
  });
  jsonOutput(evidence);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(`[verify-public-run] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
