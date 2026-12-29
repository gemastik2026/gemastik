import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import {
  atomicWriteJson,
  canonicalJson,
  isRecord,
  isUnknownArray,
  readJsonFile,
  safeJoin,
  stableDigest,
} from "./util.ts";

const FULL_GIT_SHA = /^[0-9a-f]{40}$/;
const POSITIVE_ID = /^[1-9][0-9]*$/;
const LABEL_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const ALLOWED_EVENTS = new Set(["schedule", "workflow_dispatch"]);

export class AssignmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssignmentError";
  }
}

export interface RunnerProvisioningPayload {
  schemaVersion: 1;
  repositoryId: number;
  repositoryFullName: string;
  workflowPath: string;
  workflowName?: string | undefined;
  event: string;
  ref: string;
  mainSha: string;
  candidateSha: string;
  runId: string;
  runAttempt: string;
  runKey: string;
  jobName: string;
  runnerId: number;
  runnerName: string;
  runnerLabel: string;
  labels: string[];
  receiverVmName: string;
  receiverVmId: string;
  correlationId?: string | undefined;
  createdAt: string;
  expiresAt: string;
}

export interface SignedRunnerProvisioningRecord extends RunnerProvisioningPayload {
  hmac: string;
}

export interface AssignmentExpectation {
  repositoryId: number;
  repositoryFullName: string;
  workflowPath: string;
  workflowName?: string | undefined;
  event: string;
  ref: string;
  mainSha: string;
  candidateSha: string;
  runId: string;
  runAttempt: string;
  jobName: string;
  runnerId: number;
  runnerName: string;
  runnerLabel: string;
  labels: string[];
  correlationId?: string | undefined;
}

export interface VerifiedRunnerAssignment {
  repositoryId: number;
  repositoryFullName: string;
  workflowPath: string;
  event: string;
  ref: string;
  mainSha: string;
  candidateSha: string;
  runId: string;
  runAttempt: string;
  jobId: number;
  jobName: string;
  runnerId: number;
  runnerName: string;
  runnerLabel: string;
  labels: string[];
  verifiedAt: string;
  assignmentDigest: string;
}

export type AssignmentClassification = "verified" | "pending" | "fatal" | "error";

export interface RunnerAssignmentResult {
  ok: boolean;
  classification: AssignmentClassification;
  errors: string[];
  assignment?: VerifiedRunnerAssignment | undefined;
}

function payloadFromRecord(value: Record<string, unknown>): RunnerProvisioningPayload {
  return {
    schemaVersion: 1,
    repositoryId: typeof value["repositoryId"] === "number" ? value["repositoryId"] : 0,
    repositoryFullName:
      typeof value["repositoryFullName"] === "string" ? value["repositoryFullName"] : "",
    workflowPath: typeof value["workflowPath"] === "string" ? value["workflowPath"] : "",
    ...(typeof value["workflowName"] === "string" ? { workflowName: value["workflowName"] } : {}),
    event: typeof value["event"] === "string" ? value["event"] : "",
    ref: typeof value["ref"] === "string" ? value["ref"] : "",
    mainSha: typeof value["mainSha"] === "string" ? value["mainSha"] : "",
    candidateSha: typeof value["candidateSha"] === "string" ? value["candidateSha"] : "",
    runId: typeof value["runId"] === "string" ? value["runId"] : "",
    runAttempt: typeof value["runAttempt"] === "string" ? value["runAttempt"] : "",
    runKey: typeof value["runKey"] === "string" ? value["runKey"] : "",
    jobName: typeof value["jobName"] === "string" ? value["jobName"] : "",
    runnerId: typeof value["runnerId"] === "number" ? value["runnerId"] : 0,
    runnerName: typeof value["runnerName"] === "string" ? value["runnerName"] : "",
    runnerLabel: typeof value["runnerLabel"] === "string" ? value["runnerLabel"] : "",
    labels: isUnknownArray(value["labels"])
      ? value["labels"].filter((entry): entry is string => typeof entry === "string")
      : [],
    receiverVmName: typeof value["receiverVmName"] === "string" ? value["receiverVmName"] : "",
    receiverVmId: typeof value["receiverVmId"] === "string" ? value["receiverVmId"] : "",
    ...(typeof value["correlationId"] === "string"
      ? { correlationId: value["correlationId"] }
      : {}),
    createdAt: typeof value["createdAt"] === "string" ? value["createdAt"] : "",
    expiresAt: typeof value["expiresAt"] === "string" ? value["expiresAt"] : "",
  };
}

export function validateRunnerProvisioningPayload(
  input: unknown,
  now: Date = new Date(),
): { ok: boolean; errors: string[]; payload?: RunnerProvisioningPayload | undefined } {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ["Rekaman provisioning runner harus berupa object"] };
  }
  const payload = payloadFromRecord(input);
  if (input["schemaVersion"] !== 1) errors.push("schemaVersion provisioning runner harus 1");
  if (!Number.isInteger(payload.repositoryId) || payload.repositoryId <= 0) {
    errors.push("repositoryId provisioning runner tidak valid");
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(payload.repositoryFullName)) {
    errors.push("repositoryFullName provisioning runner tidak valid");
  }
  if (!/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(payload.workflowPath)) {
    errors.push("workflowPath provisioning runner tidak valid");
  }
  if (!ALLOWED_EVENTS.has(payload.event)) {
    errors.push(`Event provisioning runner tidak diizinkan: ${payload.event}`);
  }
  if (payload.ref !== "refs/heads/main") {
    errors.push("Ref provisioning runner wajib refs/heads/main");
  }
  if (!FULL_GIT_SHA.test(payload.mainSha)) errors.push("mainSha provisioning runner tidak valid");
  if (!FULL_GIT_SHA.test(payload.candidateSha)) {
    errors.push("candidateSha provisioning runner tidak valid");
  }
  if (!POSITIVE_ID.test(payload.runId)) errors.push("runId provisioning runner tidak valid");
  if (!POSITIVE_ID.test(payload.runAttempt)) {
    errors.push("runAttempt provisioning runner tidak valid");
  }
  if (payload.runKey !== `${payload.runId}-${payload.runAttempt}`) {
    errors.push("runKey provisioning runner tidak konsisten");
  }
  if (!payload.jobName.trim()) errors.push("jobName provisioning runner wajib diisi");
  if (!Number.isInteger(payload.runnerId) || payload.runnerId <= 0) {
    errors.push("runnerId provisioning runner tidak valid");
  }
  if (!LABEL_PATTERN.test(payload.runnerName)) {
    errors.push("runnerName provisioning runner tidak valid");
  }
  if (!LABEL_PATTERN.test(payload.runnerLabel)) {
    errors.push("runnerLabel provisioning runner tidak valid");
  }
  if (payload.labels.length === 0) errors.push("labels provisioning runner wajib diisi");
  if (new Set(payload.labels).size !== payload.labels.length) {
    errors.push("labels provisioning runner duplikat");
  }
  for (const label of payload.labels) {
    if (!LABEL_PATTERN.test(label)) errors.push(`Label provisioning runner tidak valid: ${label}`);
  }
  if (!payload.labels.includes(payload.runnerLabel)) {
    errors.push("labels provisioning runner tidak memuat runnerLabel unik");
  }
  if (!payload.receiverVmName.trim() || !payload.receiverVmId.trim()) {
    errors.push("identitas VM penerima pada provisioning runner wajib diisi");
  }
  const createdMs = Date.parse(payload.createdAt);
  const expiresMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(createdMs) || !Number.isFinite(expiresMs) || expiresMs <= createdMs) {
    errors.push("Masa berlaku provisioning runner tidak valid");
  } else if (expiresMs <= now.getTime()) {
    errors.push("Rekaman provisioning runner kedaluwarsa");
  }
  return errors.length === 0 ? { ok: true, errors: [], payload } : { ok: false, errors, payload };
}

export function signRunnerProvisioningRecord(
  payload: RunnerProvisioningPayload,
  signingKey: string,
): SignedRunnerProvisioningRecord {
  if (!signingKey) throw new AssignmentError("Kunci penandatangan provisioning runner wajib diisi");
  const hmac = createHmac("sha256", signingKey).update(canonicalJson(payload)).digest("hex");
  return { ...payload, hmac };
}

export function verifySignedRunnerProvisioningRecord(
  input: unknown,
  signingKey: string,
  now: Date = new Date(),
): { ok: boolean; errors: string[]; record?: SignedRunnerProvisioningRecord | undefined } {
  if (!signingKey)
    return { ok: false, errors: ["Kunci verifikasi provisioning runner wajib diisi"] };
  if (!isRecord(input) || typeof input["hmac"] !== "string") {
    return { ok: false, errors: ["HMAC provisioning runner tidak tersedia"] };
  }
  const record = input;
  const hmacText = record["hmac"];
  if (typeof hmacText !== "string") {
    return { ok: false, errors: ["HMAC provisioning runner tidak tersedia"] };
  }
  const payload = payloadFromRecord(record);
  const expectedHmac = createHmac("sha256", signingKey).update(canonicalJson(payload)).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(hmacText, "hex");
  } catch {
    return { ok: false, errors: ["HMAC provisioning runner tidak valid"] };
  }
  if (provided.length !== expectedHmac.length || !timingSafeEqual(provided, expectedHmac)) {
    return { ok: false, errors: ["HMAC provisioning runner tidak cocok"] };
  }
  const validation = validateRunnerProvisioningPayload(record, now);
  if (!validation.ok) return { ok: false, errors: validation.errors };
  return { ok: true, errors: [], record: { ...payload, hmac: hmacText } };
}

export function runnerProvisioningRecordFile(stateRoot: string, runKey: string): string {
  return safeJoin(stateRoot, "runs", runKey, "provisioning.json");
}

export function writeRunnerProvisioningRecord(options: {
  stateRoot: string;
  record: RunnerProvisioningPayload;
  signingKey: string;
  now?: (() => Date) | undefined;
}): { file: string; record: SignedRunnerProvisioningRecord } {
  const validation = validateRunnerProvisioningPayload(
    options.record,
    (options.now ?? (() => new Date()))(),
  );
  if (!validation.ok) throw new AssignmentError(validation.errors.join("; "));
  const signed = signRunnerProvisioningRecord(options.record, options.signingKey);
  const file = runnerProvisioningRecordFile(options.stateRoot, options.record.runKey);
  atomicWriteJson(file, signed, 0o600);
  return { file, record: signed };
}

export function readRunnerProvisioningRecord(options: {
  stateRoot: string;
  runKey: string;
  signingKey: string;
  now?: (() => Date) | undefined;
}): { ok: boolean; errors: string[]; record?: SignedRunnerProvisioningRecord | undefined } {
  const file = runnerProvisioningRecordFile(options.stateRoot, options.runKey);
  if (!existsSync(file))
    return { ok: false, errors: [`Rekaman provisioning tidak ditemukan: ${file}`] };
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Rekaman provisioning rusak: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  return verifySignedRunnerProvisioningRecord(
    raw,
    options.signingKey,
    (options.now ?? (() => new Date()))(),
  );
}

export function expectationFromProvisioning(
  payload: RunnerProvisioningPayload,
): AssignmentExpectation {
  return {
    repositoryId: payload.repositoryId,
    repositoryFullName: payload.repositoryFullName,
    workflowPath: payload.workflowPath,
    ...(payload.workflowName ? { workflowName: payload.workflowName } : {}),
    event: payload.event,
    ref: payload.ref,
    mainSha: payload.mainSha,
    candidateSha: payload.candidateSha,
    runId: payload.runId,
    runAttempt: payload.runAttempt,
    jobName: payload.jobName,
    runnerId: payload.runnerId,
    runnerName: payload.runnerName,
    runnerLabel: payload.runnerLabel,
    labels: [...payload.labels],
    ...(payload.correlationId ? { correlationId: payload.correlationId } : {}),
  };
}

export function validateAssignmentExpectation(input: AssignmentExpectation): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(input.repositoryId) || input.repositoryId <= 0) {
    errors.push("repositoryId ekspektasi tidak valid");
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.repositoryFullName)) {
    errors.push("repositoryFullName ekspektasi tidak valid");
  }
  if (!/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(input.workflowPath)) {
    errors.push("workflowPath ekspektasi tidak valid");
  }
  if (!ALLOWED_EVENTS.has(input.event))
    errors.push(`Event ekspektasi tidak diizinkan: ${input.event}`);
  if (input.ref !== "refs/heads/main") errors.push("Ref ekspektasi wajib refs/heads/main");
  if (!FULL_GIT_SHA.test(input.mainSha)) errors.push("mainSha ekspektasi tidak valid");
  if (!FULL_GIT_SHA.test(input.candidateSha)) errors.push("candidateSha ekspektasi tidak valid");
  if (!POSITIVE_ID.test(input.runId)) errors.push("runId ekspektasi tidak valid");
  if (!POSITIVE_ID.test(input.runAttempt)) errors.push("runAttempt ekspektasi tidak valid");
  if (!input.jobName.trim()) errors.push("jobName ekspektasi wajib diisi");
  if (!Number.isInteger(input.runnerId) || input.runnerId <= 0) {
    errors.push("runnerId ekspektasi tidak valid");
  }
  if (!LABEL_PATTERN.test(input.runnerName)) errors.push("runnerName ekspektasi tidak valid");
  if (!LABEL_PATTERN.test(input.runnerLabel)) errors.push("runnerLabel ekspektasi tidak valid");
  if (input.labels.length === 0) errors.push("labels ekspektasi wajib diisi");
  if (new Set(input.labels).size !== input.labels.length) errors.push("labels ekspektasi duplikat");
  if (!input.labels.includes(input.runnerLabel)) {
    errors.push("labels ekspektasi tidak memuat runnerLabel");
  }
  return errors;
}

function sameStringSet(left: string[], right: string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  if (leftSet.size !== rightSet.size) return false;
  for (const item of leftSet) {
    if (!rightSet.has(item)) return false;
  }
  return true;
}

function jobNameMatches(actual: string, expected: string): boolean {
  if (actual === expected) return true;
  return actual.endsWith(` / ${expected}`) || actual.endsWith(`/${expected}`);
}

function stringField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" ? record[key] : "";
}

function nestedRepository(value: unknown): { id: number; fullName: string } | null {
  if (!isRecord(value)) return null;
  const id = typeof value["id"] === "number" ? value["id"] : Number.NaN;
  const fullName = typeof value["full_name"] === "string" ? value["full_name"] : "";
  if (!Number.isInteger(id) || id <= 0 || !fullName) return null;
  return { id, fullName };
}

function result(
  classification: AssignmentClassification,
  errors: string[],
  assignment?: VerifiedRunnerAssignment,
): RunnerAssignmentResult {
  return {
    ok: classification === "verified" && errors.length === 0,
    classification,
    errors,
    ...(assignment ? { assignment } : {}),
  };
}

export function evaluateRunnerAssignment(options: {
  run: unknown;
  jobs: unknown[];
  expected: AssignmentExpectation;
  provisioning: RunnerProvisioningPayload;
  now?: (() => Date) | undefined;
}): RunnerAssignmentResult {
  const errors: string[] = [];
  const expected = options.expected;
  const expectedErrors = validateAssignmentExpectation(expected);
  if (expectedErrors.length > 0) return result("fatal", expectedErrors);

  const provisioning = options.provisioning;
  if (provisioning.runKey !== `${expected.runId}-${expected.runAttempt}`) {
    errors.push("Rekaman provisioning bukan untuk run dan percobaan ini");
  }
  if (
    provisioning.repositoryId !== expected.repositoryId ||
    provisioning.repositoryFullName !== expected.repositoryFullName ||
    provisioning.workflowPath !== expected.workflowPath ||
    provisioning.event !== expected.event ||
    provisioning.ref !== expected.ref ||
    provisioning.mainSha !== expected.mainSha ||
    provisioning.candidateSha !== expected.candidateSha ||
    provisioning.runId !== expected.runId ||
    provisioning.runAttempt !== expected.runAttempt ||
    provisioning.jobName !== expected.jobName ||
    provisioning.runnerId !== expected.runnerId ||
    provisioning.runnerName !== expected.runnerName ||
    provisioning.runnerLabel !== expected.runnerLabel ||
    !sameStringSet(provisioning.labels, expected.labels)
  ) {
    errors.push("Rekaman provisioning berbeda dari identitas yang diharapkan");
  }
  if (errors.length > 0) return result("fatal", errors);

  if (!isRecord(options.run)) return result("fatal", ["Data run GitHub tidak valid"]);
  const run = options.run;
  const runStatus = stringField(run, "status");
  if (["queued", "waiting", "pending", "requested"].includes(runStatus)) {
    return result("pending", [`Run belum berjalan: ${runStatus}`]);
  }
  if (runStatus !== "in_progress") {
    errors.push(`Status run bukan in_progress: ${runStatus || "tidak diketahui"}`);
  }
  const runId = typeof run["id"] === "number" ? run["id"] : Number.NaN;
  const runAttempt = typeof run["run_attempt"] === "number" ? run["run_attempt"] : Number.NaN;
  if (String(runId) !== expected.runId) errors.push("ID run GitHub tidak cocok");
  if (String(runAttempt) !== expected.runAttempt) errors.push("Attempt run GitHub tidak cocok");
  const repository = nestedRepository(run["repository"]);
  if (!repository) {
    errors.push("Repository run GitHub tidak tersedia");
  } else if (
    repository.id !== expected.repositoryId ||
    repository.fullName !== expected.repositoryFullName
  ) {
    errors.push("Repository run GitHub tidak cocok dengan profil");
  }
  if (!Object.hasOwn(run, "head_repository")) {
    errors.push("Head repository run GitHub tidak tersedia");
  } else {
    const headRepository = nestedRepository(run["head_repository"]);
    if (!headRepository) {
      errors.push("Head repository run GitHub tidak valid");
    } else if (
      headRepository.id !== expected.repositoryId ||
      headRepository.fullName !== expected.repositoryFullName
    ) {
      errors.push("Head repository run GitHub tidak cocok atau berasal dari fork");
    }
  }
  if (stringField(run, "path") !== expected.workflowPath) {
    errors.push("Workflow run GitHub tidak cocok");
  }
  if (stringField(run, "event") !== expected.event) {
    errors.push("Event run GitHub tidak cocok");
  }
  const expectedBranch = expected.ref.startsWith("refs/heads/")
    ? expected.ref.slice("refs/heads/".length)
    : "";
  if (!expectedBranch || stringField(run, "head_branch") !== expectedBranch) {
    errors.push("Branch run GitHub tidak cocok");
  }
  if (stringField(run, "head_sha") !== expected.mainSha) {
    errors.push("SHA M run GitHub tidak cocok");
  }
  if (expected.correlationId) {
    const title = stringField(run, "display_title");
    const name = stringField(run, "name");
    if (!title.includes(expected.correlationId) && !name.includes(expected.correlationId)) {
      errors.push("ID korelasi run GitHub tidak cocok");
    }
  }
  if (errors.length > 0) return result("fatal", errors);

  if (!Array.isArray(options.jobs)) return result("fatal", ["Daftar job GitHub tidak valid"]);
  const seenJobIds = new Set<number>();
  for (const rawJob of options.jobs) {
    if (!isRecord(rawJob)) return result("fatal", ["Entri job GitHub tidak valid"]);
    const jobId = typeof rawJob["id"] === "number" ? rawJob["id"] : Number.NaN;
    if (!Number.isInteger(jobId) || jobId <= 0)
      return result("fatal", ["ID job GitHub tidak valid"]);
    if (seenJobIds.has(jobId)) return result("fatal", [`ID job GitHub duplikat: ${String(jobId)}`]);
    seenJobIds.add(jobId);
    const jobRunId = rawJob["run_id"];
    const jobAttempt = rawJob["run_attempt"];
    if (String(jobRunId) !== expected.runId) {
      return result("fatal", ["Daftar job GitHub memuat hasil run campuran"]);
    }
    if (jobAttempt !== undefined) {
      const attemptText =
        typeof jobAttempt === "number" || typeof jobAttempt === "string" ? String(jobAttempt) : "";
      if (attemptText !== expected.runAttempt) {
        return result("fatal", ["Daftar job GitHub memuat percobaan campuran"]);
      }
    }
  }

  const matching = options.jobs.filter((rawJob): rawJob is Record<string, unknown> => {
    if (!isRecord(rawJob)) return false;
    const name = stringField(rawJob, "name");
    return jobNameMatches(name, expected.jobName);
  });
  if (matching.length === 0) {
    return result("pending", [`Job staging belum terlihat: ${expected.jobName}`]);
  }
  if (matching.length > 1) {
    return result("fatal", ["Penugasan job staging ambigu: lebih dari satu job cocok"]);
  }
  const job = matching[0];
  if (!job) return result("fatal", ["Job staging tidak ditemukan"]);
  const jobStatus = stringField(job, "status");
  if (["queued", "waiting", "pending", "requested"].includes(jobStatus)) {
    return result("pending", [`Job staging belum berjalan: ${jobStatus}`]);
  }
  if (jobStatus !== "in_progress") {
    errors.push(`Status job staging bukan in_progress: ${jobStatus || "tidak diketahui"}`);
  }
  if (job["conclusion"] !== null && job["conclusion"] !== undefined) {
    errors.push("Job staging sudah memiliki kesimpulan");
  }
  const jobId = typeof job["id"] === "number" ? job["id"] : Number.NaN;
  if (!Number.isInteger(jobId) || jobId <= 0) errors.push("ID job staging tidak valid");
  const jobRunnerId = typeof job["runner_id"] === "number" ? job["runner_id"] : Number.NaN;
  if (!Number.isInteger(jobRunnerId) || jobRunnerId !== expected.runnerId) {
    errors.push("runner_id job staging tidak cocok dengan registrasi");
  }
  const jobRunnerName = stringField(job, "runner_name");
  if (jobRunnerName !== expected.runnerName) {
    errors.push("Nama runner job staging tidak cocok dengan registrasi");
  }
  if (Object.hasOwn(job, "head_sha") && stringField(job, "head_sha") !== expected.mainSha) {
    errors.push("SHA M job staging tidak cocok");
  }
  if (!Object.hasOwn(job, "head_sha")) errors.push("SHA M job staging tidak tersedia");
  if (expected.workflowName !== undefined) {
    const jobWorkflow = stringField(job, "workflow_name");
    if (!jobWorkflow || jobWorkflow !== expected.workflowName) {
      errors.push("Nama workflow job staging tidak cocok");
    }
  }
  const rawLabels = isUnknownArray(job["labels"]) ? job["labels"] : [];
  if (rawLabels.some((label) => typeof label !== "string")) {
    errors.push("Label job staging tidak valid");
  }
  const labels = rawLabels.filter((label): label is string => typeof label === "string");
  if (new Set(labels).size !== labels.length) errors.push("Label job staging duplikat");
  if (!labels.includes(expected.runnerLabel)) {
    errors.push("Label unik runner tidak ada pada job staging");
  }
  if (!sameStringSet(labels, expected.labels)) {
    errors.push("Label job staging tidak cocok dengan label registrasi");
  }
  if (errors.length > 0) return result("fatal", errors);

  const verifiedAt = (options.now ?? (() => new Date()))().toISOString();
  const assignmentCore = {
    repositoryId: expected.repositoryId,
    repositoryFullName: expected.repositoryFullName,
    workflowPath: expected.workflowPath,
    event: expected.event,
    ref: expected.ref,
    mainSha: expected.mainSha,
    candidateSha: expected.candidateSha,
    runId: expected.runId,
    runAttempt: expected.runAttempt,
    jobId,
    jobName: expected.jobName,
    runnerId: expected.runnerId,
    runnerName: expected.runnerName,
    runnerLabel: expected.runnerLabel,
    labels: [...expected.labels].sort(),
  };
  return result("verified", [], {
    ...assignmentCore,
    verifiedAt,
    assignmentDigest: stableDigest(assignmentCore),
  });
}

async function fetchJsonWithTimeout(options: {
  fetchImpl: typeof fetch;
  url: string;
  token: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}): Promise<unknown> {
  const controller = new AbortController();
  const timerState = { timedOut: false };
  const timer = setTimeout(() => {
    timerState.timedOut = true;
    controller.abort();
  }, options.timeoutMs);
  const onAbort = () => {
    controller.abort();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await Promise.race([
      options.fetchImpl(options.url, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${options.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal: controller.signal,
      }),
      new Promise<never>((_, reject) => {
        const abort = () => {
          reject(new AssignmentError("timeout"));
        };
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener("abort", abort, { once: true });
      }),
    ]);
    const text = await response.text();
    if (!response.ok) {
      throw new AssignmentError(`GitHub API HTTP ${String(response.status)}`);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AssignmentError("Respons GitHub API bukan JSON valid");
    }
  } catch (error) {
    if (timerState.timedOut || options.signal?.aborted === true) {
      throw new AssignmentError("timeout");
    }
    if (error instanceof AssignmentError) throw error;
    throw new AssignmentError(
      `GitHub API gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export interface RunnerAssignmentEvidencePayload {
  schemaVersion: 1;
  runId: string;
  runAttempt: string;
  runKey: string;
  mainSha: string;
  candidateSha: string;
  repositoryId: number;
  repositoryFullName: string;
  workflowPath: string;
  event: string;
  ref: string;
  jobName: string;
  jobId: number;
  runnerId: number;
  runnerName: string;
  runnerLabel: string;
  receiverVmName: string;
  receiverVmId: string;
  gpuRuntimeName: string;
  assignmentDigest: string;
  ok: boolean;
  verifiedAt: string;
  error?: string | undefined;
}

export interface SignedRunnerAssignmentEvidence extends RunnerAssignmentEvidencePayload {
  hmac: string;
}

export function assignmentEvidenceFile(stateRoot: string, runKey: string): string {
  return safeJoin(stateRoot, "evidence", `${runKey}.assignment.json`);
}

export function signRunnerAssignmentEvidence(
  payload: RunnerAssignmentEvidencePayload,
  signingKey: string,
): SignedRunnerAssignmentEvidence {
  if (!signingKey) throw new AssignmentError("Kunci penandatangan bukti penugasan wajib diisi");
  const hmac = createHmac("sha256", signingKey).update(canonicalJson(payload)).digest("hex");
  return { ...payload, hmac };
}

export function writeRunnerAssignmentEvidence(options: {
  stateRoot: string;
  payload: RunnerAssignmentEvidencePayload;
  signingKey: string;
}): { file: string; evidence: SignedRunnerAssignmentEvidence } {
  const evidence = signRunnerAssignmentEvidence(options.payload, options.signingKey);
  const file = assignmentEvidenceFile(options.stateRoot, options.payload.runKey);
  atomicWriteJson(file, evidence, 0o600);
  return { file, evidence };
}

export function verifyRunnerAssignmentEvidence(
  input: unknown,
  options: {
    signingKey: string;
    expected: {
      runId: string;
      runAttempt: string;
      mainSha?: string | undefined;
      candidateSha: string;
    };
  },
): { ok: boolean; errors: string[]; payload?: RunnerAssignmentEvidencePayload | undefined } {
  if (!options.signingKey) {
    return { ok: false, errors: ["Kunci verifikasi bukti penugasan wajib diisi"] };
  }
  if (!isRecord(input) || typeof input["hmac"] !== "string") {
    return { ok: false, errors: ["Format bukti penugasan runner tidak valid"] };
  }
  const raw = input;
  if (
    raw["schemaVersion"] !== 1 ||
    typeof raw["runId"] !== "string" ||
    typeof raw["runAttempt"] !== "string" ||
    typeof raw["runKey"] !== "string" ||
    typeof raw["mainSha"] !== "string" ||
    typeof raw["candidateSha"] !== "string" ||
    typeof raw["repositoryId"] !== "number" ||
    typeof raw["repositoryFullName"] !== "string" ||
    typeof raw["workflowPath"] !== "string" ||
    typeof raw["event"] !== "string" ||
    typeof raw["ref"] !== "string" ||
    typeof raw["jobName"] !== "string" ||
    typeof raw["jobId"] !== "number" ||
    typeof raw["runnerId"] !== "number" ||
    typeof raw["runnerName"] !== "string" ||
    typeof raw["runnerLabel"] !== "string" ||
    typeof raw["receiverVmName"] !== "string" ||
    typeof raw["receiverVmId"] !== "string" ||
    typeof raw["gpuRuntimeName"] !== "string" ||
    typeof raw["assignmentDigest"] !== "string" ||
    typeof raw["ok"] !== "boolean" ||
    typeof raw["verifiedAt"] !== "string"
  ) {
    return { ok: false, errors: ["Format bukti penugasan runner tidak valid"] };
  }
  const payload: RunnerAssignmentEvidencePayload = {
    schemaVersion: 1,
    runId: raw["runId"],
    runAttempt: raw["runAttempt"],
    runKey: raw["runKey"],
    mainSha: raw["mainSha"],
    candidateSha: raw["candidateSha"],
    repositoryId: raw["repositoryId"],
    repositoryFullName: raw["repositoryFullName"],
    workflowPath: raw["workflowPath"],
    event: raw["event"],
    ref: raw["ref"],
    jobName: raw["jobName"],
    jobId: raw["jobId"],
    runnerId: raw["runnerId"],
    runnerName: raw["runnerName"],
    runnerLabel: raw["runnerLabel"],
    receiverVmName: raw["receiverVmName"],
    receiverVmId: raw["receiverVmId"],
    gpuRuntimeName: raw["gpuRuntimeName"],
    assignmentDigest: raw["assignmentDigest"],
    ok: raw["ok"],
    verifiedAt: raw["verifiedAt"],
    ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {}),
  };
  const hmacValue = raw["hmac"];
  if (typeof hmacValue !== "string") {
    return { ok: false, errors: ["HMAC bukti penugasan tidak valid"] };
  }
  const expectedHmac = createHmac("sha256", options.signingKey)
    .update(canonicalJson(payload))
    .digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(hmacValue, "hex");
  } catch {
    return { ok: false, errors: ["HMAC bukti penugasan tidak valid"] };
  }
  if (provided.length !== expectedHmac.length || !timingSafeEqual(provided, expectedHmac)) {
    return { ok: false, errors: ["HMAC bukti penugasan tidak cocok"] };
  }
  const errors: string[] = [];
  if (
    payload.runId !== options.expected.runId ||
    payload.runAttempt !== options.expected.runAttempt
  ) {
    errors.push("Identitas run bukti penugasan tidak cocok");
  }
  if (payload.runKey !== `${payload.runId}-${payload.runAttempt}`) {
    errors.push("runKey bukti penugasan tidak konsisten");
  }
  if (!FULL_GIT_SHA.test(payload.mainSha)) {
    errors.push("SHA M bukti penugasan tidak valid");
  }
  if (options.expected.mainSha !== undefined && payload.mainSha !== options.expected.mainSha) {
    errors.push("SHA M bukti penugasan tidak cocok");
  }
  if (payload.candidateSha !== options.expected.candidateSha) {
    errors.push("SHA S bukti penugasan tidak cocok");
  }
  if (!payload.ok) errors.push("Verifikasi penugasan runner gagal");
  if (!/^[0-9a-f]{64}$/.test(payload.assignmentDigest)) {
    errors.push("Digest penugasan tidak valid");
  }
  if (!payload.receiverVmName || !payload.receiverVmId || !payload.gpuRuntimeName) {
    errors.push("Bukti penugasan tidak mengikat VM penerima dan runtime GPU");
  }
  if (payload.receiverVmName === payload.gpuRuntimeName) {
    errors.push("VM penerima dan runtime GPU tidak terpisah pada bukti penugasan");
  }
  return errors.length === 0 ? { ok: true, errors: [], payload } : { ok: false, errors, payload };
}

export function verifyRunnerAssignmentEvidenceFile(options: {
  stateRoot: string;
  runKey: string;
  signingKey: string;
  expected: {
    runId: string;
    runAttempt: string;
    mainSha?: string | undefined;
    candidateSha: string;
  };
}): { ok: boolean; errors: string[]; payload?: RunnerAssignmentEvidencePayload | undefined } {
  const file = assignmentEvidenceFile(options.stateRoot, options.runKey);
  if (!existsSync(file)) {
    return { ok: false, errors: [`Bukti penugasan runner tidak ditemukan: ${file}`] };
  }
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Bukti penugasan runner rusak: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  return verifyRunnerAssignmentEvidence(raw, {
    signingKey: options.signingKey,
    expected: options.expected,
  });
}

export interface RunnerAssignmentFetchOptions {
  fetchImpl?: typeof fetch | undefined;
  token: string;
  apiUrl?: string | undefined;
  repositoryFullName: string;
  runId: string;
  runAttempt: string;
  expected: AssignmentExpectation;
  provisioning: RunnerProvisioningPayload;
  requestTimeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  now?: (() => Date) | undefined;
}

export async function fetchRunnerAssignment(
  options: RunnerAssignmentFetchOptions,
): Promise<RunnerAssignmentResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return result("error", ["fetch tidak tersedia"]);
  if (!options.token.trim()) return result("error", ["Token baca GitHub wajib diisi"]);
  const expectationErrors = validateAssignmentExpectation(options.expected);
  if (expectationErrors.length > 0) return result("fatal", expectationErrors);
  const repo = options.repositoryFullName;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return result("fatal", ["Nama repo GitHub untuk verifikasi penugasan tidak valid"]);
  }
  const apiBase = (options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  try {
    const run = await fetchJsonWithTimeout({
      fetchImpl,
      url: `${apiBase}/repos/${repo}/actions/runs/${options.runId}/attempts/${options.runAttempt}`,
      token: options.token,
      timeoutMs: requestTimeoutMs,
      signal: options.signal,
    });
    const jobs: unknown[] = [];
    let expectedTotal: number | null = null;
    for (let page = 1; page <= 100; page += 1) {
      const payload = await fetchJsonWithTimeout({
        fetchImpl,
        url: `${apiBase}/repos/${repo}/actions/runs/${options.runId}/attempts/${options.runAttempt}/jobs?filter=all&per_page=100&page=${String(page)}`,
        token: options.token,
        timeoutMs: requestTimeoutMs,
        signal: options.signal,
      });
      if (!isRecord(payload) || !isUnknownArray(payload["jobs"])) {
        return result("error", ["Respons daftar job GitHub tidak valid"]);
      }
      const total = payload["total_count"];
      if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
        return result("error", ["total_count job GitHub tidak valid"]);
      }
      if (expectedTotal === null) expectedTotal = total;
      if (total !== expectedTotal) {
        return result("error", ["total_count job GitHub berubah saat paginasi"]);
      }
      const pageJobs = payload["jobs"];
      for (const job of pageJobs) jobs.push(job);
      if (jobs.length > expectedTotal) {
        return result("error", ["Jumlah job GitHub melebihi total_count"]);
      }
      if (jobs.length === expectedTotal) break;
      if (pageJobs.length === 0) {
        return result("error", ["Paginasi job GitHub berhenti sebelum lengkap"]);
      }
      if (page === 100) return result("error", ["Paginasi job GitHub melebihi batas"]);
    }
    return evaluateRunnerAssignment({
      run,
      jobs,
      expected: options.expected,
      provisioning: options.provisioning,
      now: options.now,
    });
  } catch (error) {
    if (!(error instanceof AssignmentError)) {
      return result("error", [
        `Verifikasi penugasan gagal: ${error instanceof Error ? error.message : String(error)}`,
      ]);
    }
    if (error.message === "timeout") {
      return result("error", ["Verifikasi penugasan runner timeout"]);
    }
    return result("error", [error.message]);
  }
}
