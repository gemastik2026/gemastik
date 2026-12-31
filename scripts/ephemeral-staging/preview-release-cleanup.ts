import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { PreviewQueueStore } from "./preview-queue.ts";
import { readPreviewHostLock } from "./preview-runtime.ts";
import { clearHostQuarantine, hostQuarantineFile, runLockFile } from "./runtime.ts";
import { atomicWriteJson, isRecord, readJsonFile, safeJoin } from "./util.ts";

const VM_NAME_PATTERN = /^gemastik-preview-[1-9][0-9]*-[1-9][0-9]*-[0-9a-f]{8}$/;
const MARKER_FILE = ".preview-run.json";

export interface PreviewCleanupProcessController {
  isAlive(pid: number): boolean;
  stop(pid: number, graceMs: number): Promise<boolean>;
}

export interface PreviewHostCleanupOptions {
  stateRoot: string;
  workRoot: string;
  now?: (() => Date) | undefined;
  processController?: PreviewCleanupProcessController | undefined;
  processStopGraceMs?: number | undefined;
}

export interface PreviewHostCleanupResult {
  ok: boolean;
  residue: string[];
  removedProcesses: number[];
  removedDirectories: string[];
  revokedRoutes: number;
  cleanedSessions: number[];
  lockRemoved: boolean;
  evidenceFile: string;
}

function requireAbsolute(value: unknown, label: string): string {
  if (typeof value !== "string" || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) {
    throw new Error(`${label} wajib path absolut`);
  }
  return path.normalize(value);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

function createDefaultProcessController(): PreviewCleanupProcessController {
  return {
    isAlive: isProcessAlive,
    async stop(pid, graceMs) {
      if (!isProcessAlive(pid)) return true;
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        return !isProcessAlive(pid);
      }
      const deadline = Date.now() + graceMs;
      while (Date.now() < deadline) {
        if (!isProcessAlive(pid)) return true;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 100);
        });
      }
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        return !isProcessAlive(pid);
      }
      return !isProcessAlive(pid);
    },
  };
}

function readMarkerPid(runtimeDir: string): number | null {
  const markerFile = safeJoin(runtimeDir, MARKER_FILE);
  if (!existsSync(markerFile)) return null;
  const raw: unknown = readJsonFile(markerFile);
  if (!isRecord(raw) || raw["schemaVersion"] !== 1 || typeof raw["pid"] !== "number") {
    throw new Error("Marker runtime preview rusak");
  }
  const pid = raw["pid"];
  if (!Number.isSafeInteger(pid) || pid < 0) throw new Error("PID marker runtime preview rusak");
  return pid;
}

export async function cleanupPreviewHost(
  options: PreviewHostCleanupOptions,
): Promise<PreviewHostCleanupResult> {
  const stateRoot = requireAbsolute(options.stateRoot, "stateRoot");
  const workRoot = requireAbsolute(options.workRoot, "workRoot");
  if (stateRoot === workRoot) throw new Error("stateRoot dan workRoot wajib terpisah");
  const now = options.now ?? (() => new Date());
  const controller = options.processController ?? createDefaultProcessController();
  const graceMs = options.processStopGraceMs ?? 30_000;
  const residue: string[] = [];
  const removedProcesses: number[] = [];
  const removedDirectories: string[] = [];
  let revokedRoutes = 0;
  const cleanedSessions: number[] = [];
  let lockRemoved = false;

  if (existsSync(workRoot)) {
    const stat = statSync(workRoot);
    if (!stat.isDirectory()) {
      residue.push(`workroot:bukan-direktori`);
    } else {
      for (const entry of readdirSync(workRoot).sort()) {
        const runtimeDir = safeJoin(workRoot, entry);
        if (!VM_NAME_PATTERN.test(entry)) {
          residue.push(`unexpected:${entry}`);
          continue;
        }
        let pid: number | null;
        try {
          pid = readMarkerPid(runtimeDir);
        } catch (error) {
          residue.push(`marker:${entry}:${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        if (pid === null) {
          residue.push(`marker-hilang:${entry}`);
          continue;
        }
        if (pid > 1 && controller.isAlive(pid)) {
          const stopped = await controller.stop(pid, graceMs);
          if (!stopped || controller.isAlive(pid)) {
            residue.push(`process:${String(pid)}`);
            continue;
          }
          removedProcesses.push(pid);
        }
        rmSync(runtimeDir, { recursive: true, force: true });
        if (existsSync(runtimeDir)) {
          residue.push(`directory:${entry}`);
        } else {
          removedDirectories.push(runtimeDir);
        }
      }
      if (!residue.some((item) => item.startsWith("unexpected:"))) {
        const remaining = readdirSync(workRoot);
        for (const entry of remaining) residue.push(`unexpected:${entry}`);
      }
    }
  }

  const queueFile = path.join(stateRoot, "preview", "queue.sqlite3");
  if (existsSync(queueFile)) {
    const queue = new PreviewQueueStore({ stateRoot, now });
    try {
      const routeSessions = new Set<number>();
      for (const route of queue.listRoutes()) {
        if (route.state === "active") routeSessions.add(route.sessionId);
      }
      for (const sessionId of routeSessions) {
        queue.revokeSessionRoutes(sessionId, now(), 410);
        revokedRoutes += 1;
      }
      const cleanupOk = residue.length === 0;
      const active = queue.getActiveSession();
      if (active) {
        queue.revokeSessionRoutes(active.id, now(), 410);
        if (active.status === "reserved") {
          queue.abortReservedSession({
            sessionId: active.id,
            generation: active.generation,
            reason: "restart_reconcile",
            now: now(),
          });
          cleanedSessions.push(active.id);
        } else {
          const stopping =
            active.status === "stopping" || active.status === "cleaning"
              ? active
              : queue.beginSessionStop({
                  sessionId: active.id,
                  generation: active.generation,
                  reason: "restart_reconcile",
                  now: now(),
                });
          const cleaned = queue.completeSessionCleanup({
            sessionId: stopping.id,
            generation: stopping.generation,
            ok: cleanupOk,
            residue: cleanupOk ? [] : residue,
            now: now(),
          });
          if (cleanupOk) cleanedSessions.push(cleaned.id);
          else residue.push(`session:${String(cleaned.id)}:blocked`);
        }
      } else if (queue.isSlotBlocked()) {
        const failed = [...queue.listSessions()]
          .reverse()
          .find((session) => session.status === "failed");
        if (failed) {
          const retry = queue.markSessionCleanupFailedRetry(failed.id, now());
          const cleaned = queue.completeSessionCleanup({
            sessionId: retry.id,
            generation: retry.generation,
            ok: cleanupOk,
            residue: cleanupOk ? [] : residue,
            now: now(),
          });
          if (cleanupOk) cleanedSessions.push(cleaned.id);
          else residue.push(`session:${String(cleaned.id)}:blocked`);
        } else if (cleanupOk) {
          queue.recordEvent("cleanup_operator_verified_empty", { residue: [] }, { now: now() });
        }
      }
    } finally {
      queue.close();
    }
  }

  if (residue.length === 0) {
    const lockFile = runLockFile(stateRoot);
    if (existsSync(lockFile)) {
      const snapshot = readPreviewHostLock(stateRoot);
      if (snapshot !== null && snapshot.owner.startsWith("preview:")) {
        rmSync(lockFile, { force: true });
        lockRemoved = true;
      } else if (snapshot === null) {
        residue.push("host-lock:rusak");
      } else {
        residue.push(`host-lock:${snapshot.owner}`);
      }
    }
    if (existsSync(hostQuarantineFile(stateRoot))) {
      try {
        const raw: unknown = readJsonFile(hostQuarantineFile(stateRoot));
        if (
          isRecord(raw) &&
          typeof raw["runKey"] === "string" &&
          raw["runKey"].startsWith("preview-")
        ) {
          clearHostQuarantine(stateRoot);
        } else {
          residue.push("host-quarantine:aktif");
        }
      } catch {
        residue.push("host-quarantine:rusak");
      }
    }
  }

  const timestamp = now().toISOString().replace(/[:.]/g, "-");
  const evidenceFile = safeJoin(stateRoot, "preview", `cleanup-evidence-${timestamp}.json`);
  const result: PreviewHostCleanupResult = {
    ok: residue.length === 0,
    residue: [...new Set(residue)],
    removedProcesses,
    removedDirectories,
    revokedRoutes,
    cleanedSessions,
    lockRemoved,
    evidenceFile,
  };
  atomicWriteJson(
    evidenceFile,
    {
      schemaVersion: 1,
      kind: "pr-preview-cleanup-evidence",
      createdAt: now().toISOString(),
      ...result,
    },
    0o600,
  );
  return result;
}

function requireEnvAbsolute(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || !path.isAbsolute(value)) {
    throw new Error(`${key} wajib path absolut`);
  }
  return path.normalize(value);
}

async function main(): Promise<void> {
  const stateRoot = requireEnvAbsolute(process.env, "GEMASTIK_PREVIEW_STATE_ROOT");
  const workRoot = requireEnvAbsolute(process.env, "GEMASTIK_PREVIEW_WORK_ROOT");
  const result = await cleanupPreviewHost({ stateRoot, workRoot });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-release-cleanup] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
