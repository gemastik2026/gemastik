import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import type { NightlyReservation } from "./preview-queue.ts";
import {
  previewLockMatchesSession,
  readPreviewHostLock,
  releasePreviewSessionLock,
} from "./preview-runtime.ts";
import { isRecord } from "./util.ts";

const MAX_REQUEST_BYTES = 64 * 1024;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEFAULT_RESERVE_TIMEOUT_MS = 45 * 60 * 1000;
const POLL_INTERVAL_MS = 500;

export class PreviewCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewCliError";
  }
}

export interface PreviewCliStreams {
  stdin: AsyncIterable<Buffer | string>;
  stdout: { write(text: string): void };
  stderr: { write(text: string): void };
  env: NodeJS.ProcessEnv;
  loadContract?: ((file: string) => PreviewContract) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new PreviewCliError(`${label} wajib berupa string`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new PreviewCliError(`${label} wajib berupa bilangan bulat positif`);
  }
  return value;
}

function requireSha(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!SHA_PATTERN.test(text)) throw new PreviewCliError(`${label} wajib SHA penuh`);
  return text;
}

function requireAbsoluteEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.length === 0 || !path.isAbsolute(value)) {
    throw new PreviewCliError(`${key} wajib berupa path absolut`);
  }
  return path.normalize(value);
}

async function readJsonRequest(
  stream: AsyncIterable<Buffer | string>,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    total += buffer.length;
    if (total > MAX_REQUEST_BYTES) throw new PreviewCliError("Permintaan preview terlalu besar");
    chunks.push(buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new PreviewCliError("Permintaan preview bukan JSON yang valid");
  }
  if (!isRecord(parsed)) throw new PreviewCliError("Permintaan preview wajib berupa objek");
  return parsed;
}

function validateRepositoryIdentity(
  contract: PreviewContract,
  input: Record<string, unknown>,
): { repository: string; repositoryId: number } {
  const repository = requireString(input["repository"], "repository");
  if (!REPOSITORY_PATTERN.test(repository)) throw new PreviewCliError("repository tidak valid");
  if (!contract.allowedRepositories.includes(repository)) {
    throw new PreviewCliError("repository tidak diizinkan");
  }
  const repositoryId = requirePositiveInteger(input["repositoryId"], "repositoryId");
  if (repository === contract.repository && repositoryId !== contract.repositoryId) {
    throw new PreviewCliError("repositoryId tidak cocok dengan kontrak");
  }
  return { repository, repositoryId };
}

function validateWorkflowContext(repository: string, input: Record<string, unknown>): void {
  const workflowRef = requireString(input["workflowRef"], "workflowRef");
  if (workflowRef !== `${repository}/.github/workflows/nightly.yml@refs/heads/main`) {
    throw new PreviewCliError("workflowRef tidak valid untuk nightly");
  }
  const event = requireString(input["event"], "event");
  if (event !== "schedule" && event !== "workflow_dispatch") {
    throw new PreviewCliError("event nightly tidak diizinkan");
  }
  const ref = requireString(input["ref"], "ref");
  if (ref !== "refs/heads/main") throw new PreviewCliError("ref nightly wajib main");
}

function formatReservation(reservation: NightlyReservation): Record<string, unknown> {
  return {
    reservationId: reservation.id,
    status: reservation.status,
    sessionId: reservation.sessionId,
    repositoryId: reservation.repositoryId,
    repository: reservation.repository,
    runId: reservation.runId,
    runAttempt: reservation.runAttempt,
    candidateSha: reservation.candidateSha,
    expectedMainSha: reservation.expectedMainSha,
  };
}

async function waitForGrantedReservation(options: {
  queue: PreviewQueueStore;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  timeoutMs: number;
  sleep: (ms: number) => Promise<void>;
}): Promise<NightlyReservation> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const reservation = options.queue.getNightlyReservation(
      options.repositoryId,
      options.runId,
      options.runAttempt,
    );
    if (!reservation) throw new PreviewCliError("Reservasi nightly hilang");
    if (reservation.status === "granted" || reservation.status === "active") return reservation;
    if (reservation.status === "cancelled" || reservation.status === "released") {
      throw new PreviewCliError(`Reservasi nightly berstatus ${reservation.status}`);
    }
    if (Date.now() >= deadline) {
      throw new PreviewCliError("Reservasi nightly belum mendapat slot sebelum batas waktu");
    }
    await options.sleep(POLL_INTERVAL_MS);
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

type PreviewCliCommand =
  "nightly-reserve" | "nightly-status" | "nightly-cancel" | "nightly-release";

const COMMAND_ALIASES: Record<string, PreviewCliCommand> = {
  "nightly-reserve": "nightly-reserve",
  "staging-reserve": "nightly-reserve",
  "nightly-status": "nightly-status",
  "staging-reservation-status": "nightly-status",
  "nightly-cancel": "nightly-cancel",
  "staging-cancel": "nightly-cancel",
  "nightly-release": "nightly-release",
  "staging-release": "nightly-release",
};

export async function runPreviewCli(
  argv: readonly string[],
  streams: PreviewCliStreams,
): Promise<number> {
  const rawCommand = argv[0];
  const command =
    rawCommand !== undefined && Object.hasOwn(COMMAND_ALIASES, rawCommand)
      ? COMMAND_ALIASES[rawCommand]
      : undefined;
  if (command === undefined) {
    streams.stderr.write(
      "[preview] Perintah tidak dikenal. Gunakan: nightly-reserve, nightly-status, nightly-cancel\n",
    );
    return 2;
  }
  if (argv.length > 1) {
    streams.stderr.write("[preview] Argumen tambahan tidak diizinkan\n");
    return 2;
  }
  try {
    const stateRoot = requireAbsoluteEnv(streams.env, "GEMASTIK_PREVIEW_STATE_ROOT");
    const contractFile = requireAbsoluteEnv(streams.env, "GEMASTIK_PREVIEW_CONTRACT");
    const loadContract = streams.loadContract ?? loadPreviewContract;
    const contract = loadContract(contractFile);
    const input = await readJsonRequest(streams.stdin);
    const queue = new PreviewQueueStore({ stateRoot });
    try {
      const identity = validateRepositoryIdentity(contract, input);
      const runId = requirePositiveInteger(input["runId"], "runId");
      const runAttempt = requirePositiveInteger(input["runAttempt"], "runAttempt");
      if (command === "nightly-cancel") {
        const previous = queue.getNightlyReservation(identity.repositoryId, runId, runAttempt);
        const reservation = queue.cancelNightlyReservation({
          repositoryId: identity.repositoryId,
          runId,
          runAttempt,
          now: new Date(),
        });
        if (
          previous?.sessionId !== null &&
          previous?.sessionId !== undefined &&
          reservation?.status === "cancelled"
        ) {
          const session = queue.getSession(previous.sessionId);
          if (
            session !== null &&
            session.status === "cleaned" &&
            previewLockMatchesSession(readPreviewHostLock(stateRoot), session)
          ) {
            releasePreviewSessionLock(stateRoot, session);
          }
        }
        streams.stdout.write(JSON.stringify({ ok: true, reservation }, null, 2) + "\n");
        return 0;
      }
      if (command === "nightly-status") {
        const reservation = queue.getNightlyReservation(identity.repositoryId, runId, runAttempt);
        streams.stdout.write(JSON.stringify({ ok: true, reservation }, null, 2) + "\n");
        return 0;
      }
      if (command === "nightly-release") {
        const runnerRemoved = input["runnerRemoved"];
        if (typeof runnerRemoved !== "boolean") {
          throw new PreviewCliError("runnerRemoved wajib berupa boolean");
        }
        const released = queue.releaseNightlyReservation({
          repositoryId: identity.repositoryId,
          runId,
          runAttempt,
          runnerRemoved,
          now: new Date(),
        });
        if (previewLockMatchesSession(readPreviewHostLock(stateRoot), released.session)) {
          releasePreviewSessionLock(stateRoot, released.session);
        }
        streams.stdout.write(
          JSON.stringify(
            {
              ok: true,
              reservation: released.reservation,
              generation: released.session.generation,
              released: true,
            },
            null,
            2,
          ) + "\n",
        );
        return 0;
      }
      validateWorkflowContext(identity.repository, input);
      const candidateSha = requireSha(input["candidateSha"], "candidateSha");
      const expectedMainSha = requireSha(input["expectedMainSha"], "expectedMainSha");
      const registered = queue.registerNightlyReservation({
        repositoryId: identity.repositoryId,
        repository: identity.repository,
        runId,
        runAttempt,
        candidateSha,
        expectedMainSha,
        now: new Date(),
      });
      const timeoutRaw = streams.env["GEMASTIK_PREVIEW_RESERVE_TIMEOUT_MS"];
      const timeoutMs =
        timeoutRaw === undefined ? DEFAULT_RESERVE_TIMEOUT_MS : Number.parseInt(timeoutRaw, 10);
      if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
        throw new PreviewCliError("GEMASTIK_PREVIEW_RESERVE_TIMEOUT_MS tidak valid");
      }
      if (timeoutMs === 0 && registered.reservation.status === "waiting") {
        streams.stdout.write(
          JSON.stringify({ ok: true, ...formatReservation(registered.reservation) }, null, 2) +
            "\n",
        );
        return 0;
      }
      const granted = await waitForGrantedReservation({
        queue,
        repositoryId: identity.repositoryId,
        runId,
        runAttempt,
        timeoutMs,
        sleep: streams.sleep ?? defaultSleep,
      });
      streams.stdout.write(
        JSON.stringify({ ok: true, ...formatReservation(granted) }, null, 2) + "\n",
      );
      return 0;
    } finally {
      queue.close();
    }
  } catch (error) {
    streams.stderr.write(
      `[preview:${command}] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

async function main(): Promise<void> {
  process.exitCode = await runPreviewCli(process.argv.slice(2), {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main();
}
