import { readFileSync } from "node:fs";
import process from "node:process";
import { isRecord } from "./util.ts";

export interface WorkerProcessRecord {
  schemaVersion: number;
  pid: number;
  runKey?: string | undefined;
  stateRoot?: string | undefined;
  startedAt?: string | undefined;
  bootId?: string | null | undefined;
  startTimeTicks?: string | null | undefined;
}

export interface ProcessIdentity {
  bootId: string;
  startTimeTicks: string;
}

export interface ProcStat {
  state: string;
  startTimeTicks: string;
}

export function parseProcStat(text: string): ProcStat | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const fields = text
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const state = fields[0];
  const rawStart = fields[19];
  if (!state || rawStart === undefined || !/^[0-9]+$/.test(rawStart)) return null;
  return { state, startTimeTicks: rawStart };
}

export function readBootId(): string | null {
  try {
    const text = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

export function readProcessIdentity(pid: number): ProcessIdentity | null {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    const bootId = readBootId();
    if (bootId === null) return null;
    const stat = parseProcStat(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
    if (stat === null || stat.state === "Z" || stat.state === "X") return null;
    return { bootId, startTimeTicks: stat.startTimeTicks };
  } catch {
    return null;
  }
}

export function currentProcessIdentity(): ProcessIdentity | null {
  return readProcessIdentity(process.pid);
}

export function readWorkerProcessRecordFile(file: string): WorkerProcessRecord | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8")
      .replace(/^\uFEFF/, "")
      .trim();
  } catch {
    return null;
  }
  if (/^[1-9][0-9]*$/.test(text)) {
    return { schemaVersion: 1, pid: Number(text) };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parseWorkerProcessRecord(parsed);
  } catch {
    return null;
  }
}

export function parseWorkerProcessRecord(raw: unknown): WorkerProcessRecord | null {
  if (!isRecord(raw)) return null;
  const record = raw;
  const pid = record["pid"];
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  const schemaVersion = record["schemaVersion"];
  if (schemaVersion !== 1 && schemaVersion !== 2) return null;
  const bootId = record["bootId"];
  const startTimeTicks = record["startTimeTicks"];
  if (schemaVersion === 2) {
    if (bootId !== null && typeof bootId !== "string") return null;
    if (startTimeTicks !== null && typeof startTimeTicks !== "string") return null;
    if (typeof startTimeTicks === "string" && !/^[0-9]+$/.test(startTimeTicks)) return null;
  }
  return {
    schemaVersion,
    pid,
    runKey: typeof record["runKey"] === "string" ? record["runKey"] : undefined,
    stateRoot: typeof record["stateRoot"] === "string" ? record["stateRoot"] : undefined,
    startedAt: typeof record["startedAt"] === "string" ? record["startedAt"] : undefined,
    bootId: typeof bootId === "string" ? bootId : bootId === null ? null : undefined,
    startTimeTicks:
      typeof startTimeTicks === "string"
        ? startTimeTicks
        : startTimeTicks === null
          ? null
          : undefined,
  };
}

export type WorkerProcessStatus = "alive" | "dead" | "reused" | "unknown";

export function classifyWorkerProcessRecord(
  record: WorkerProcessRecord,
  pid: number = record.pid,
  identityReader: (pid: number) => ProcessIdentity | null = readProcessIdentity,
): WorkerProcessStatus {
  const expectedBootId = record.bootId ?? null;
  const expectedStart = record.startTimeTicks ?? null;
  if (expectedBootId === null || expectedStart === null) {
    return "unknown";
  }
  const current = identityReader(pid);
  if (current === null) {
    return "dead";
  }
  if (current.bootId !== expectedBootId || current.startTimeTicks !== expectedStart) {
    return "reused";
  }
  return "alive";
}

export function processCommandMatchesWorker(
  pid: number,
  context: { runKey: string; stateRoot: string },
): WorkerProcessStatus {
  if (process.platform !== "linux") return "unknown";
  try {
    const cmdline = readFileSync(`/proc/${String(pid)}/cmdline`, "utf8");
    const args = cmdline.split("\0").filter(Boolean);
    if (
      !args.some((arg) => arg.includes("host-worker")) ||
      !args.includes(context.runKey) ||
      !args.some((arg) => arg.includes(context.stateRoot))
    ) {
      return "reused";
    }
    return "alive";
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return "dead";
    return "unknown";
  }
}
