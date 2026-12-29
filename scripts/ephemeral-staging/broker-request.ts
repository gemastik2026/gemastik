import { isRecord, stableDigest } from "./util.ts";

export const DEFAULT_MAX_REQUEST_BYTES = 2 * 1024 * 1024;
export const MAX_JIT_CONFIG_BYTES = 1024 * 1024;

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RUNNER_LABEL_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const WORKFLOW_PATH = ".github/workflows/nightly.yml";
const WORKFLOW_REF_SUFFIX = `/${WORKFLOW_PATH}@refs/heads/main`;

export type BrokerAction = "provision" | "launch-jit-runner" | "staging-evidence" | "finalize";

export class BrokerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrokerError";
  }
}

export interface BrokerIdentity {
  repository: string;
  repositoryId: number;
  workflowRef: string;
  event: "schedule" | "workflow_dispatch";
  ref: "refs/heads/main";
  runId: number;
  runAttempt: number;
  runKey: string;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  mode: "warm" | "cold";
  promotionEnabled: boolean;
}

export interface ProvisionRequest extends BrokerIdentity {
  schemaVersion: 1;
  action: "provision";
  headRepository: {
    id: number;
    fullName: string;
  };
  jobId: number;
  runnerId: number;
  runnerLabel: string;
}

export interface LaunchJitRunnerRequest extends BrokerIdentity {
  schemaVersion: 1;
  action: "launch-jit-runner";
  jobId: number;
  runnerId: number;
  runnerLabel: string;
  jitConfig: string;
}

export interface StagingEvidenceRequest extends BrokerIdentity {
  schemaVersion: 1;
  action: "staging-evidence";
  jobId: number;
  runnerId: number;
  runnerLabel: string;
}

export interface FinalizeRequest extends BrokerIdentity {
  schemaVersion: 1;
  action: "finalize";
  jobId: number;
  stagingJobId: number;
  runnerId: number;
  runnerLabel: string;
}

export type BrokerRequest =
  ProvisionRequest | LaunchJitRunnerRequest | StagingEvidenceRequest | FinalizeRequest;

export interface BrokerRequestForAction {
  provision: ProvisionRequest;
  "launch-jit-runner": LaunchJitRunnerRequest;
  "staging-evidence": StagingEvidenceRequest;
  finalize: FinalizeRequest;
}

function fail(message: string): never {
  throw new BrokerError(message);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} wajib berupa objek`);
  return value;
}

function assertExactKeys(
  record: Record<string, unknown>,
  expectedKeys: readonly string[],
  label: string,
): void {
  const expected = new Set(expectedKeys);
  for (const key of Object.keys(record)) {
    if (!expected.has(key)) fail(`${label} memuat field tidak dikenal: ${key}`);
  }
  for (const key of expectedKeys) {
    if (!Object.hasOwn(record, key)) fail(`${label} wajib memuat field: ${key}`);
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib berupa string`);
  return value;
}

function requirePattern(value: unknown, pattern: RegExp, label: string): string {
  const text = requireString(value, label);
  if (!pattern.test(text)) fail(`${label} tidak valid`);
  return text;
}

function requirePositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${label} wajib berupa bilangan bulat positif numerik`);
  }
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") fail(`${label} wajib berupa boolean`);
  return value;
}

function requireSha(value: unknown, label: string): string {
  return requirePattern(value, SHA_PATTERN, label);
}

function requireCorrelationId(value: unknown): string {
  return requirePattern(value, CORRELATION_ID_PATTERN, "correlationId");
}

function requireJitConfig(value: unknown): string {
  const text = requireString(value, "jitConfig");
  if (Buffer.byteLength(text, "utf8") > MAX_JIT_CONFIG_BYTES) {
    fail("jitConfig melebihi batas ukuran");
  }
  if (!/^[\x21-\x7e]+$/.test(text)) fail("jitConfig tidak valid");
  return text;
}

function parseRunnerNonce(value: unknown, runKey: string): string {
  const label = requirePattern(value, RUNNER_LABEL_PATTERN, "runnerLabel");
  const prefix = `gemastik-ephemeral-${runKey}-`;
  if (!label.startsWith(prefix)) {
    fail("runnerLabel harus memuat runKey percobaan");
  }
  const nonce = label.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) {
    fail("runnerLabel harus memuat nonce unik 8-64 karakter");
  }
  return nonce;
}

export function runnerNonceFromLabel(runnerLabel: string, runKey: string): string {
  return parseRunnerNonce(runnerLabel, runKey);
}

function parseIdentity(record: Record<string, unknown>): BrokerIdentity {
  const repository = requirePattern(record["repository"], REPOSITORY_PATTERN, "repository");
  const repositoryId = requirePositiveInteger(record["repositoryId"], "repositoryId");
  const workflowRef = requireString(record["workflowRef"], "workflowRef");
  if (workflowRef !== `${repository}${WORKFLOW_REF_SUFFIX}`) {
    fail("workflowRef wajib menunjuk nightly.yml@refs/heads/main pada repository yang sama");
  }
  const event = requirePattern(record["event"], /^(?:schedule|workflow_dispatch)$/, "event");
  if (event !== "schedule" && event !== "workflow_dispatch") fail("event tidak diizinkan");
  const ref = requireString(record["ref"], "ref");
  if (ref !== "refs/heads/main") fail("ref wajib refs/heads/main");
  const runId = requirePositiveInteger(record["runId"], "runId");
  const runAttempt = requirePositiveInteger(record["runAttempt"], "runAttempt");
  const runKey = requireString(record["runKey"], "runKey");
  if (runKey !== `${String(runId)}-${String(runAttempt)}`) {
    fail("runKey tidak cocok dengan runId-runAttempt");
  }
  const candidateSha = requireSha(record["candidateSha"], "candidateSha");
  const expectedMainSha = requireSha(record["expectedMainSha"], "expectedMainSha");
  const correlationId = requireCorrelationId(record["correlationId"]);
  const mode = requirePattern(record["mode"], /^(?:warm|cold)$/, "mode");
  if (mode !== "warm" && mode !== "cold") fail("mode tidak diizinkan");
  const promotionEnabled = requireBoolean(record["promotionEnabled"], "promotionEnabled");
  if (mode === "cold" && promotionEnabled) {
    fail("Mode cold tidak boleh mengaktifkan promosi");
  }
  return {
    repository,
    repositoryId,
    workflowRef,
    event,
    ref: "refs/heads/main",
    runId,
    runAttempt,
    runKey,
    candidateSha,
    expectedMainSha,
    correlationId,
    mode,
    promotionEnabled,
  };
}

function parseCommon(
  record: Record<string, unknown>,
  expectedAction: BrokerAction | undefined,
): { identity: BrokerIdentity; jobId: number; runnerId: number; runnerLabel: string } {
  if (record["schemaVersion"] !== 1) fail("schemaVersion wajib 1");
  const action = requireString(record["action"], "action");
  if (
    action !== "provision" &&
    action !== "launch-jit-runner" &&
    action !== "staging-evidence" &&
    action !== "finalize"
  ) {
    fail("action tidak dikenal");
  }
  if (expectedAction !== undefined && action !== expectedAction) {
    fail(`action wajib ${expectedAction}`);
  }
  const identity = parseIdentity(record);
  const jobId = requirePositiveInteger(record["jobId"], "jobId");
  const runnerId = requirePositiveInteger(record["runnerId"], "runnerId");
  const runnerLabel = requireString(record["runnerLabel"], "runnerLabel");
  parseRunnerNonce(runnerLabel, identity.runKey);
  return { identity, jobId, runnerId, runnerLabel };
}

export function parseBrokerRequestText<A extends BrokerAction>(
  text: string,
  expectedAction: A,
  maxBytes?: number,
): BrokerRequestForAction[A];
export function parseBrokerRequestText(
  text: string,
  expectedAction?: undefined,
  maxBytes?: number,
): BrokerRequest;
export function parseBrokerRequestText(
  text: string,
  expectedAction?: BrokerAction,
  maxBytes: number = DEFAULT_MAX_REQUEST_BYTES,
): BrokerRequest {
  if (typeof text !== "string" || text.length === 0) fail("Permintaan broker kosong");
  if (Buffer.byteLength(text, "utf8") > maxBytes) fail("Permintaan broker melebihi batas ukuran");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    fail("Permintaan broker bukan JSON yang valid");
  }
  const record = requireRecord(parsed, "Permintaan broker");
  if (record["schemaVersion"] !== 1) fail("schemaVersion wajib 1");
  const action = requireString(record["action"], "action");
  if (
    action !== "provision" &&
    action !== "launch-jit-runner" &&
    action !== "staging-evidence" &&
    action !== "finalize"
  ) {
    fail("action tidak dikenal");
  }
  if (expectedAction !== undefined && action !== expectedAction) {
    fail(`action wajib ${expectedAction}`);
  }
  if (action === "provision") {
    assertExactKeys(
      record,
      [
        "schemaVersion",
        "action",
        "repository",
        "repositoryId",
        "headRepository",
        "workflowRef",
        "event",
        "ref",
        "runId",
        "runAttempt",
        "runKey",
        "jobId",
        "runnerId",
        "runnerLabel",
        "candidateSha",
        "expectedMainSha",
        "correlationId",
        "mode",
        "promotionEnabled",
      ],
      "Permintaan provision",
    );
    const common = parseCommon(record, "provision");
    const head = requireRecord(record["headRepository"], "headRepository");
    assertExactKeys(head, ["id", "fullName"], "headRepository");
    const headId = requirePositiveInteger(head["id"], "headRepository.id");
    const headFullName = requirePattern(
      head["fullName"],
      REPOSITORY_PATTERN,
      "headRepository.fullName",
    );
    if (headId !== common.identity.repositoryId || headFullName !== common.identity.repository) {
      fail("headRepository wajib cocok dengan repository target");
    }
    return {
      schemaVersion: 1,
      action: "provision",
      ...common.identity,
      headRepository: { id: headId, fullName: headFullName },
      jobId: common.jobId,
      runnerId: common.runnerId,
      runnerLabel: common.runnerLabel,
    };
  }
  if (action === "launch-jit-runner") {
    assertExactKeys(
      record,
      [
        "schemaVersion",
        "action",
        "repository",
        "repositoryId",
        "workflowRef",
        "event",
        "ref",
        "runId",
        "runAttempt",
        "runKey",
        "jobId",
        "runnerId",
        "runnerLabel",
        "candidateSha",
        "expectedMainSha",
        "correlationId",
        "mode",
        "promotionEnabled",
        "jitConfig",
      ],
      "Permintaan launch-jit-runner",
    );
    const common = parseCommon(record, "launch-jit-runner");
    return {
      schemaVersion: 1,
      action: "launch-jit-runner",
      ...common.identity,
      jobId: common.jobId,
      runnerId: common.runnerId,
      runnerLabel: common.runnerLabel,
      jitConfig: requireJitConfig(record["jitConfig"]),
    };
  }
  if (action === "staging-evidence") {
    assertExactKeys(
      record,
      [
        "schemaVersion",
        "action",
        "repository",
        "repositoryId",
        "workflowRef",
        "event",
        "ref",
        "runId",
        "runAttempt",
        "runKey",
        "jobId",
        "runnerId",
        "runnerLabel",
        "candidateSha",
        "expectedMainSha",
        "correlationId",
        "mode",
        "promotionEnabled",
      ],
      "Permintaan staging-evidence",
    );
    const common = parseCommon(record, "staging-evidence");
    return {
      schemaVersion: 1,
      action: "staging-evidence",
      ...common.identity,
      jobId: common.jobId,
      runnerId: common.runnerId,
      runnerLabel: common.runnerLabel,
    };
  }
  assertExactKeys(
    record,
    [
      "schemaVersion",
      "action",
      "repository",
      "repositoryId",
      "workflowRef",
      "event",
      "ref",
      "runId",
      "runAttempt",
      "runKey",
      "jobId",
      "stagingJobId",
      "runnerId",
      "runnerLabel",
      "candidateSha",
      "expectedMainSha",
      "correlationId",
      "mode",
      "promotionEnabled",
    ],
    "Permintaan finalize",
  );
  const stagingJobId = requirePositiveInteger(record["stagingJobId"], "stagingJobId");
  const common = parseCommon(record, "finalize");
  return {
    schemaVersion: 1,
    action: "finalize",
    ...common.identity,
    jobId: common.jobId,
    stagingJobId,
    runnerId: common.runnerId,
    runnerLabel: common.runnerLabel,
  };
}

export async function readBrokerRequest<A extends BrokerAction>(
  stream: AsyncIterable<Buffer | string>,
  expectedAction: A,
  maxBytes: number = DEFAULT_MAX_REQUEST_BYTES,
): Promise<BrokerRequestForAction[A]> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    total += buffer.length;
    if (total > maxBytes) fail("Permintaan broker melebihi batas ukuran");
    chunks.push(buffer);
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text: string;
  try {
    text = decoder.decode(Buffer.concat(chunks));
  } catch {
    fail("Permintaan broker bukan UTF-8 yang valid");
  }
  return parseBrokerRequestText(text, expectedAction, maxBytes);
}

export function requestBindingDigest(request: BrokerRequest): string {
  const stagingJobId = request.action === "finalize" ? request.stagingJobId : request.jobId;
  return stableDigest({
    repository: request.repository,
    repositoryId: request.repositoryId,
    workflowRef: request.workflowRef,
    event: request.event,
    ref: request.ref,
    runId: request.runId,
    runAttempt: request.runAttempt,
    runKey: request.runKey,
    stagingJobId,
    candidateSha: request.candidateSha,
    expectedMainSha: request.expectedMainSha,
    correlationId: request.correlationId,
    mode: request.mode,
    promotionEnabled: request.promotionEnabled,
    runnerId: request.runnerId,
    runnerLabel: request.runnerLabel,
  });
}
