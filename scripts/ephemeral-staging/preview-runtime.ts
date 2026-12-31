import { existsSync } from "node:fs";
import type { HostLockHandle } from "./runtime.ts";
import { acquireHostLock, heartbeatHostLock, releaseHostLock, runLockFile } from "./runtime.ts";
import type { PreviewContract } from "./preview-contract.ts";
import type { PreviewSession } from "./preview-queue.ts";
import { isRecord, readJsonFile } from "./util.ts";

export interface PreviewStartInput {
  session: PreviewSession;
  contract: PreviewContract;
  hostLock: HostLockHandle;
  signal?: AbortSignal | undefined;
}

export interface PreviewStartResult {
  ok: boolean;
  platformHealthy: boolean;
  ppidHealthy: boolean;
  ingressIdentityVerified: boolean;
  platformTarget?: string | undefined;
  ppidTarget?: string | undefined;
  deploymentId?: number | null | undefined;
  failureReason?: string | undefined;
  runUrl?: string | undefined;
  residue?: readonly string[] | undefined;
}

export interface PreviewStopInput {
  session: PreviewSession;
  contract: PreviewContract;
  hostLock: HostLockHandle;
}

export interface PreviewStopResult {
  ok: boolean;
  verifiedEmpty: boolean;
  residue: readonly string[];
  protectedIntact?: boolean | undefined;
  removed?: readonly string[] | undefined;
  discovered?: readonly string[] | undefined;
}

export interface PreviewHostInspection {
  empty: boolean;
  residualResources: readonly string[];
  liveProcesses: readonly string[];
  errors: readonly string[];
}

export interface PreviewRuntimeAdapter {
  start(input: PreviewStartInput): Promise<PreviewStartResult>;
  stop(input: PreviewStopInput): Promise<PreviewStopResult>;
  inspect(input: { contract: PreviewContract; stateRoot: string }): Promise<PreviewHostInspection>;
}

export interface PreviewHostLockSnapshot {
  runKey: string;
  owner: string;
  expiresAt: string;
}

export function readPreviewHostLock(stateRoot: string): PreviewHostLockSnapshot | null {
  const lockFile = runLockFile(stateRoot);
  if (!existsSync(lockFile)) return null;
  try {
    const raw: unknown = readJsonFile(lockFile);
    if (!isRecord(raw)) return { runKey: "", owner: "", expiresAt: "" };
    return {
      runKey: typeof raw["runKey"] === "string" ? raw["runKey"] : "",
      owner: typeof raw["owner"] === "string" ? raw["owner"] : "",
      expiresAt: typeof raw["expiresAt"] === "string" ? raw["expiresAt"] : "",
    };
  } catch {
    return { runKey: "", owner: "", expiresAt: "" };
  }
}

export function previewHostLockActive(
  snapshot: PreviewHostLockSnapshot | null,
  now: Date,
): boolean {
  if (!snapshot) return false;
  const expires = Date.parse(snapshot.expiresAt);
  return Number.isFinite(expires) && expires > now.getTime();
}

export function previewLockMatchesSession(
  snapshot: PreviewHostLockSnapshot | null,
  session: PreviewSession,
): boolean {
  return (
    snapshot !== null &&
    snapshot.runKey === session.hostLockRunKey &&
    snapshot.owner === session.hostLockOwner
  );
}

export function hostLockForSession(session: PreviewSession): HostLockHandle {
  return {
    lockFile: "",
    runKey: session.hostLockRunKey,
    owner: session.hostLockOwner,
    expiresAt: 0,
  };
}

export function acquirePreviewSessionLock(input: {
  stateRoot: string;
  session: PreviewSession;
  ttlMs: number;
  now: Date;
}): HostLockHandle {
  return acquireHostLock({
    stateRoot: input.stateRoot,
    runKey: input.session.hostLockRunKey,
    owner: input.session.hostLockOwner,
    ttlMs: input.ttlMs,
    now: () => input.now,
  });
}

export function heartbeatPreviewSessionLock(input: {
  stateRoot: string;
  session: PreviewSession;
  ttlMs: number;
  now: () => Date;
}): boolean {
  const handle: HostLockHandle = {
    ...hostLockForSession(input.session),
    lockFile: runLockFile(input.stateRoot),
  };
  try {
    const snapshot = readPreviewHostLock(input.stateRoot);
    if (!previewLockMatchesSession(snapshot, input.session)) return false;
    heartbeatHostLock(handle, input.ttlMs, input.now);
    return true;
  } catch {
    return false;
  }
}

export function releasePreviewSessionLock(stateRoot: string, session: PreviewSession): void {
  releaseHostLock({
    ...hostLockForSession(session),
    lockFile: runLockFile(stateRoot),
  });
}

export function attachHostLockFile(stateRoot: string, session: PreviewSession): HostLockHandle {
  return {
    ...hostLockForSession(session),
    lockFile: runLockFile(stateRoot),
  };
}

export function createFailClosedPreviewRuntime(reason: string): PreviewRuntimeAdapter {
  const message = reason || "Adapter runtime preview host belum dipasang";
  return {
    start() {
      return Promise.resolve({
        ok: false,
        platformHealthy: false,
        ppidHealthy: false,
        ingressIdentityVerified: false,
        failureReason: message,
        residue: [],
      });
    },
    stop() {
      return Promise.resolve({
        ok: false,
        verifiedEmpty: false,
        residue: [message],
        protectedIntact: false,
      });
    },
    inspect() {
      return Promise.resolve({
        empty: false,
        residualResources: [],
        liveProcesses: [],
        errors: [message],
      });
    },
  };
}

export function validatePreviewStartProof(input: PreviewStartResult): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!input.ok) errors.push(input.failureReason ?? "Runtime preview gagal start");
  if (!input.platformHealthy) errors.push("Platform /api/health belum sehat");
  if (!input.ppidHealthy) errors.push("Gateway PPID belum merespons");
  if (!input.ingressIdentityVerified)
    errors.push("Identitas deployment lewat ingress belum terbukti");
  if (typeof input.platformTarget !== "string" || !input.platformTarget.trim()) {
    errors.push("Target platform preview tidak tersedia");
  }
  if (typeof input.ppidTarget !== "string" || !input.ppidTarget.trim()) {
    errors.push("Target gateway PPID preview tidak tersedia");
  }
  return { ok: errors.length === 0, errors };
}

export function validatePreviewStopProof(input: PreviewStopResult): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!input.ok) errors.push("Cleanup runtime preview gagal");
  if (!input.verifiedEmpty) errors.push("Host belum terverifikasi kosong");
  if (input.residue.length > 0) errors.push(`Residu tersisa: ${input.residue.join(", ")}`);
  if (input.protectedIntact === false) errors.push("Path terlindungi berubah");
  return { ok: errors.length === 0, errors };
}

export function previewHostRequirements(contract: PreviewContract): Record<string, unknown> {
  return {
    maxConcurrentRuns: 1,
    maxParallelHeavyBuilds: 1,
    vmProfile: contract.vmProfile,
    timeouts: {
      buildTimeoutMs: contract.buildTimeoutMs,
      startupTimeoutMs: contract.startupTimeoutMs,
      cleanupTimeoutMs: contract.cleanupTimeoutMs,
    },
    isolatedRequirements: contract.isolatedRequirements,
  };
}
