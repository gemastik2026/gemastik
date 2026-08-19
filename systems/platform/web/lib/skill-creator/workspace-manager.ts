import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SKILL_ENTRYPOINT, type ResourceScope } from "@/lib/skills/types";
import {
  CREATOR_WORKSPACE_LIMITS,
  CreatorWorkspaceError,
  type CreatorSessionAuth,
  type CreatorSessionInfo,
  type CreatorShellExecutionResult,
  type CreatorShellExecutor,
  type CreatorShellResourceLimitKind,
  type CreatorWorkspaceCommandOutcome,
  type CreatorWorkspaceDiff,
  type CreatorWorkspaceErrorCode,
  type CreatorWorkspaceFile,
  type CreatorWorkspaceManager,
  type CreatorStablePackage,
  type CreatorWorkspacePatchOperation,
  type CreatorWorkspaceSeedFile,
  type CreatorWorkspaceSnapshot,
  type CreatorWorkspaceTarget,
  type CreatorQualityLedger,
} from "./workspace-contracts";
import {
  applyWorkspacePatch,
  buildWorkspaceDiff,
  cloneCheckpoint,
  materializeWorkspaceSeed,
  scanWorkspace,
  type CreatorWorkspaceManifest,
} from "./workspace-policy";
import {
  createCreatorShellExecutor,
  CreatorShellResourceLimitError,
  type CreatorExecutorClock,
} from "./shell-executor";
import { CreatorMemorySession } from "./session";

export type CreatorWorkspaceManagerDeps = {
  executor: CreatorShellExecutor | (() => CreatorShellExecutor);
  tmpDir?: string;
  rootDir?: string;
  now?: () => Date;
  clock?: (() => Date) | CreatorExecutorClock;
  setTimeout?: CreatorExecutorClock["setTimeout"];
  clearTimeout?: CreatorExecutorClock["clearTimeout"];
  startSweeper?: boolean;
};

type SessionStatus = "active" | "stopping" | "stopped";

type Mutex = {
  acquire(): Promise<() => void>;
};

type SessionEntry = {
  sessionId: string;
  actorHash: string;
  scope: string;
  target: CreatorWorkspaceTarget;
  workflowRevisionId: string;
  rootPath: string;
  checkpointPath: string;
  operationPath: string;
  version: number;
  manifest: CreatorWorkspaceManifest;
  rootChecksum: string;
  mutex: Mutex;
  activeAbortController: AbortController | null;
  operationInFlight: boolean;
  status: SessionStatus;
  lastActivityAt: Date;
  createdAt: Date;
  cleanupRetry: boolean;
  agentSession: CreatorMemorySession;
  quality: CreatorQualityLedger;
};

type OutcomeParts = {
  promoted: boolean;
  workspaceVersion: number;
  snapshot: CreatorWorkspaceSnapshot;
  rootChecksum: string;
  changedPaths: string[];
  diff: CreatorWorkspaceDiff;
  errorCode: CreatorWorkspaceErrorCode | null;
};

function createMutex(): Mutex {
  let tail: Promise<void> = Promise.resolve();
  return {
    acquire(): Promise<() => void> {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const previous = tail;
      tail = previous.then(() => gate);
      return previous.then(() => release);
    },
  };
}

function hashActor(actorId: string): string {
  return createHash("sha256").update(actorId, "utf8").digest("hex");
}

function normalizeScope(scope: ResourceScope): string {
  return scope.kind === "platform" ? "platform" : `institution:${scope.institutionId}`;
}

function deriveMimeType(file: { path: string; isText: boolean }): string {
  if (!file.isText) return "application/octet-stream";
  return file.path === SKILL_ENTRYPOINT ? "text/markdown" : "text/plain";
}

function sessionGone(): CreatorWorkspaceError {
  return new CreatorWorkspaceError("CREATOR_SESSION_GONE", "Sesi workspace tidak ditemukan.");
}

function versionConflict(): CreatorWorkspaceError {
  return new CreatorWorkspaceError("CREATOR_WORKSPACE_CONFLICT", "Versi workspace kedaluwarsa.");
}

function collectChangedPaths(diff: CreatorWorkspaceDiff): string[] {
  const paths = new Set<string>();
  for (const path of diff.created) paths.add(path);
  for (const path of diff.updated) paths.add(path);
  for (const path of diff.deleted) paths.add(path);
  for (const renamed of diff.renamed) {
    paths.add(renamed.from);
    paths.add(renamed.to);
  }
  return [...paths].sort();
}

function emptyQualityLedger(): CreatorQualityLedger {
  return {
    testCases: [],
    testFingerprint: null,
    validation: null,
    evaluation: null,
    toolErrors: [],
  };
}

function cloneQualityLedger(value: CreatorQualityLedger): CreatorQualityLedger {
  return structuredClone(value);
}

function extractErrorCode(error: unknown): CreatorWorkspaceErrorCode | null {
  if (error instanceof CreatorWorkspaceError) return error.code;
  return null;
}

const CREATOR_WORKSPACE_MANAGER_KEY = Symbol.for("creator.workspaceManager.v1");

export function createCreatorWorkspaceManager(
  deps: CreatorWorkspaceManagerDeps,
): CreatorWorkspaceManager {
  const executor: CreatorShellExecutor =
    typeof deps.executor === "function" ? deps.executor() : deps.executor;
  const tmpDir = deps.tmpDir ?? deps.rootDir ?? tmpdir();
  const clockObject: CreatorExecutorClock | null =
    deps.clock !== null && typeof deps.clock === "object" ? deps.clock : null;
  const clockFn: (() => Date) | null = typeof deps.clock === "function" ? deps.clock : null;
  const nowFn: () => Date = deps.now ?? clockFn ?? (() => new Date());
  const startSweeper = deps.startSweeper ?? true;
  const setTimeoutFn: (handler: () => void, ms: number) => unknown =
    deps.setTimeout ?? clockObject?.setTimeout ?? ((handler, ms) => setTimeout(handler, ms));
  const clearTimeoutFn: (handle: unknown) => void =
    deps.clearTimeout ?? clockObject?.clearTimeout ??
    ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  const registry = new Map<string, SessionEntry>();
  let startupCleanup: Promise<void> | null = null;
  let sweeperHandle: unknown = null;

  async function readCheckpointFile(entry: SessionEntry, path: string): Promise<Buffer> {
    try {
      return await readFile(join(entry.checkpointPath, path));
    } catch {
      throw sessionGone();
    }
  }

  async function buildSnapshot(entry: SessionEntry): Promise<CreatorWorkspaceSnapshot> {
    const files: CreatorWorkspaceFile[] = [];
    const sorted = [...entry.manifest.files].sort((a, b) => a.path.localeCompare(b.path));
    for (const file of sorted) {
      const bytes = await readCheckpointFile(entry, file.path);
      files.push({
        id: randomUUID(),
        path: file.path,
        mimeType: deriveMimeType(file),
        byteSize: file.byteSize,
        checksum: file.checksum,
        isText: file.isText,
        text: file.isText ? new TextDecoder("utf-8").decode(bytes) : null,
        contentBase64: file.isText ? null : Buffer.from(bytes).toString("base64"),
      });
    }
    return {
      workspaceVersion: entry.version,
      rootChecksum: entry.rootChecksum,
      files,
    };
  }

  async function buildInfo(entry: SessionEntry): Promise<CreatorSessionInfo> {
    return {
      sessionId: entry.sessionId,
      workflowRevisionId: entry.workflowRevisionId,
      target: entry.target,
      snapshot: await buildSnapshot(entry),
    };
  }

  function assertActiveOwned(input: CreatorSessionAuth): SessionEntry {
    const entry = registry.get(input.sessionId);
    if (entry === undefined || entry.status !== "active") throw sessionGone();
    if (entry.actorHash !== hashActor(input.actorId)) throw sessionGone();
    if (entry.scope !== normalizeScope(input.scope)) throw sessionGone();
    return entry;
  }

  function isRegisteredRoot(rootPath: string): boolean {
    for (const entry of registry.values()) {
      if (entry.rootPath === rootPath) return true;
    }
    return false;
  }

  async function cleanupOrphans(at: Date = nowFn()): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(tmpDir, { withFileTypes: true });
    } catch {
      return;
    }
    const candidates = entries
      .filter((entry) => entry.isDirectory() && /^creator-session-/.test(entry.name))
      .map((entry) => join(tmpDir, entry.name));
    for (const dir of candidates) {
      if (isRegisteredRoot(dir)) continue;
      try {
        const stats = await stat(dir);
        if (at.getTime() - stats.mtimeMs < CREATOR_WORKSPACE_LIMITS.idleMs) continue;
      } catch {
        continue;
      }
      try {
        await rm(dir, { recursive: true, force: true });
      } catch {
        void 0;
      }
    }
  }

  async function retryRemoval(entry: SessionEntry): Promise<void> {
    entry.agentSession.dispose();
    try {
      await rm(entry.rootPath, { recursive: true, force: true });
      registry.delete(entry.sessionId);
    } catch {
      entry.cleanupRetry = true;
    }
  }

  async function stopEntry(entry: SessionEntry): Promise<void> {
    entry.status = "stopping";
    entry.agentSession.dispose();
    if (entry.activeAbortController !== null) {
      entry.activeAbortController.abort();
    }
    const release = await entry.mutex.acquire();
    try {
      try {
        await rm(entry.rootPath, { recursive: true, force: true });
        registry.delete(entry.sessionId);
      } catch {
        entry.status = "stopped";
        entry.cleanupRetry = true;
      }
    } finally {
      release();
    }
  }

  async function unchanged(
    entry: SessionEntry,
    errorCode: CreatorWorkspaceErrorCode | null,
  ): Promise<OutcomeParts> {
    return {
      promoted: false,
      workspaceVersion: entry.version,
      snapshot: await buildSnapshot(entry),
      rootChecksum: entry.rootChecksum,
      changedPaths: [],
      diff: { created: [], updated: [], deleted: [], renamed: [] },
      errorCode,
    };
  }

  async function settleOperation(
    entry: SessionEntry,
    operationPath: string,
    previousManifest: CreatorWorkspaceManifest,
  ): Promise<OutcomeParts> {
    let newManifest: CreatorWorkspaceManifest;
    try {
      newManifest = await scanWorkspace(operationPath, {
        maxPackageBytes: CREATOR_WORKSPACE_LIMITS.maxPackageBytes,
      });
    } catch (error) {
      await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    if (newManifest.rootChecksum === entry.rootChecksum) {
      await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
      return unchanged(entry, null);
    }
    const newCheckpointPath = join(entry.rootPath, `checkpoint-v${entry.version + 1}`);
    try {
      await rename(operationPath, newCheckpointPath);
    } catch (error) {
      await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    const previousCheckpoint = entry.checkpointPath;
    const diff = buildWorkspaceDiff(previousManifest, newManifest);
    const changedPaths = collectChangedPaths(diff);
    entry.checkpointPath = newCheckpointPath;
    entry.version += 1;
    entry.manifest = newManifest;
    entry.rootChecksum = newManifest.rootChecksum;
    entry.quality.validation = null;
    entry.quality.evaluation = null;
    entry.lastActivityAt = nowFn();
    await rm(previousCheckpoint, { recursive: true, force: true }).catch(() => undefined);
    return {
      promoted: true,
      workspaceVersion: entry.version,
      snapshot: await buildSnapshot(entry),
      rootChecksum: entry.rootChecksum,
      changedPaths,
      diff,
      errorCode: null,
    };
  }

  function syntheticExecution(error: unknown): CreatorShellExecutionResult {
    let resourceLimit: CreatorShellResourceLimitKind = "none";
    if (error instanceof CreatorShellResourceLimitError) resourceLimit = error.resourceLimit;
    return {
      exitCode: null,
      stdout: "",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      timedOut: error instanceof CreatorWorkspaceError && error.code === "CREATOR_SHELL_TIMEOUT",
      resourceLimit,
    };
  }

  function outcomeFromParts(
    execution: CreatorShellExecutionResult,
    parts: OutcomeParts,
  ): CreatorWorkspaceCommandOutcome {
    return { execution, ...parts };
  }

  async function outcomeForError(
    entry: SessionEntry,
    error: unknown,
  ): Promise<CreatorWorkspaceCommandOutcome> {
    return outcomeFromParts(syntheticExecution(error), await unchanged(entry, extractErrorCode(error)));
  }

  function ensureSweeper(): void {
    if (sweeperHandle !== null || !startSweeper) return;
    const schedule = (): void => {
      const handle = setTimeoutFn(() => {
        void sweepExpired();
        schedule();
      }, CREATOR_WORKSPACE_LIMITS.sweepMs);
      sweeperHandle = handle;
      if (handle !== null && typeof handle === "object" && "unref" in handle) {
        (handle as { unref: () => void }).unref();
      }
    };
    schedule();
  }

  async function createSession(input: {
    actorId: string;
    scope: ResourceScope;
    workflowRevisionId: string;
    target: CreatorWorkspaceTarget;
    seedFiles: CreatorWorkspaceSeedFile[];
  }): Promise<CreatorSessionInfo> {
    if (startupCleanup === null) {
      startupCleanup = cleanupOrphans(nowFn());
    }
    await startupCleanup;
    const rootPath = await mkdtemp(join(tmpDir, "creator-session-"));
    try {
      await chmod(rootPath, 0o700).catch(() => undefined);
      const checkpointPath = join(rootPath, "checkpoint-v1");
      await mkdir(checkpointPath, { recursive: true, mode: 0o700 });
      await materializeWorkspaceSeed(checkpointPath, input.seedFiles);
      const manifest = await scanWorkspace(checkpointPath);
      const sessionId = randomBytes(16).toString("base64url");
      const now = nowFn();
      const entry: SessionEntry = {
        sessionId,
        actorHash: hashActor(input.actorId),
        scope: normalizeScope(input.scope),
        target: input.target,
        workflowRevisionId: input.workflowRevisionId,
        rootPath,
        checkpointPath,
        operationPath: "",
        version: 1,
        manifest,
        rootChecksum: manifest.rootChecksum,
        mutex: createMutex(),
        activeAbortController: null,
        operationInFlight: false,
        status: "active",
        lastActivityAt: now,
        createdAt: now,
        cleanupRetry: false,
        agentSession: new CreatorMemorySession(sessionId),
        quality: emptyQualityLedger(),
      };
      registry.set(sessionId, entry);
      ensureSweeper();
      return buildInfo(entry);
    } catch (error) {
      await rm(rootPath, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function getSession(input: CreatorSessionAuth): Promise<CreatorSessionInfo> {
    const entry = assertActiveOwned(input);
    const release = await entry.mutex.acquire();
    try {
      if (entry.status !== "active") throw sessionGone();
      entry.lastActivityAt = nowFn();
      return buildInfo(entry);
    } finally {
      release();
    }
  }

  function getAgentSession(input: CreatorSessionAuth): CreatorMemorySession {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    return entry.agentSession;
  }

  function disposeAgentSession(input: CreatorSessionAuth): void {
    const entry = registry.get(input.sessionId);
    if (entry === undefined) return;
    if (entry.actorHash !== hashActor(input.actorId)) return;
    if (entry.scope !== normalizeScope(input.scope)) return;
    entry.agentSession.dispose();
  }

  function getQualityLedger(input: CreatorSessionAuth): CreatorQualityLedger {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    return cloneQualityLedger(entry.quality);
  }

  function replaceQualityTestCases(input: CreatorSessionAuth & {
    testCases: CreatorQualityLedger["testCases"];
    testFingerprint: string;
  }): CreatorQualityLedger {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    entry.quality = {
      ...emptyQualityLedger(),
      testCases: structuredClone(input.testCases),
      testFingerprint: input.testFingerprint,
    };
    return cloneQualityLedger(entry.quality);
  }

  function recordQualityValidation(input: CreatorSessionAuth & {
    rootChecksum: string;
    result: NonNullable<CreatorQualityLedger["validation"]>["result"];
  }): CreatorQualityLedger {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    entry.quality.validation = {
      rootChecksum: input.rootChecksum,
      result: structuredClone(input.result),
    };
    return cloneQualityLedger(entry.quality);
  }

  function recordQualityEvaluation(input: CreatorSessionAuth & {
    rootChecksum: string;
    testFingerprint: string;
    results: NonNullable<CreatorQualityLedger["evaluation"]>["results"];
  }): CreatorQualityLedger {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    entry.quality.evaluation = {
      rootChecksum: input.rootChecksum,
      testFingerprint: input.testFingerprint,
      results: structuredClone(input.results),
    };
    return cloneQualityLedger(entry.quality);
  }

  function recordQualityToolError(input: CreatorSessionAuth & { code: string }): CreatorQualityLedger {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    if (!entry.quality.toolErrors.includes(input.code)) entry.quality.toolErrors.push(input.code);
    return cloneQualityLedger(entry.quality);
  }

  function clearQualityToolErrors(input: CreatorSessionAuth): CreatorQualityLedger {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    entry.quality.toolErrors = [];
    return cloneQualityLedger(entry.quality);
  }

  function invalidateQualityEvidence(input: CreatorSessionAuth): CreatorQualityLedger {
    const entry = assertActiveOwned(input);
    entry.lastActivityAt = nowFn();
    entry.quality.validation = null;
    entry.quality.evaluation = null;
    return cloneQualityLedger(entry.quality);
  }

  async function withStablePackage<T>(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
  }, operation: (stable: CreatorStablePackage) => Promise<T>): Promise<T> {
    const entry = assertActiveOwned(input);
    const release = await entry.mutex.acquire();
    try {
      if (entry.status !== "active") throw sessionGone();
      if (entry.version !== input.expectedWorkspaceVersion) throw versionConflict();
      entry.lastActivityAt = nowFn();
      entry.operationInFlight = true;
      try {
        const files: CreatorWorkspaceSeedFile[] = [];
        for (const file of entry.manifest.files) {
          const bytes = await readCheckpointFile(entry, file.path);
          files.push({ path: file.path, mimeType: deriveMimeType(file), bytes });
        }
        return await operation({ info: await buildInfo(entry), files });
      } finally {
        entry.operationInFlight = false;
      }
    } finally {
      release();
    }
  }

  async function readStablePackage(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
  }): Promise<CreatorStablePackage> {
    return withStablePackage(input, async (stable) => stable);
  }

  async function executeShell(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
    command: string;
    signal: AbortSignal;
  }): Promise<CreatorWorkspaceCommandOutcome> {
    const entry = assertActiveOwned(input);
    if (entry.version !== input.expectedWorkspaceVersion) throw versionConflict();
    const release = await entry.mutex.acquire();
    try {
      if (entry.status !== "active") throw sessionGone();
      if (entry.version !== input.expectedWorkspaceVersion) throw versionConflict();
      entry.lastActivityAt = nowFn();
      entry.operationInFlight = true;
      const operationPath = join(entry.rootPath, `operation-${randomUUID()}`);
      entry.operationPath = operationPath;
      try {
        await cloneCheckpoint(entry.checkpointPath, operationPath);
      } catch (error) {
        await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
        return outcomeForError(entry, error);
      }
      const controller = new AbortController();
      entry.activeAbortController = controller;
      if (input.signal.aborted) controller.abort();
      const onCallerAbort = (): void => controller.abort();
      input.signal.addEventListener("abort", onCallerAbort, { once: true });
      let execution: CreatorShellExecutionResult;
      try {
        execution = await executor.run({
          operationPath,
          command: input.command,
          signal: controller.signal,
        });
      } catch (error) {
        await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
        return outcomeForError(entry, error);
      } finally {
        input.signal.removeEventListener("abort", onCallerAbort);
      }
      await rm(join(operationPath, ".creator-tmp"), { recursive: true, force: true }).catch(() => undefined);
      if (execution.exitCode !== 0) {
        await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
        return outcomeFromParts(execution, await unchanged(entry, null));
      }
      try {
        return outcomeFromParts(execution, await settleOperation(entry, operationPath, entry.manifest));
      } catch (error) {
        return outcomeForError(entry, error);
      }
    } finally {
      entry.activeAbortController = null;
      entry.operationPath = "";
      entry.operationInFlight = false;
      release();
    }
  }

  async function applyManualPatch(input: CreatorSessionAuth & {
    expectedWorkspaceVersion: number;
    operations: CreatorWorkspacePatchOperation[];
  }): Promise<CreatorSessionInfo> {
    const entry = assertActiveOwned(input);
    if (entry.version !== input.expectedWorkspaceVersion) throw versionConflict();
    const release = await entry.mutex.acquire();
    try {
      if (entry.status !== "active") throw sessionGone();
      if (entry.version !== input.expectedWorkspaceVersion) throw versionConflict();
      entry.lastActivityAt = nowFn();
      entry.operationInFlight = true;
      const operationPath = join(entry.rootPath, `operation-${randomUUID()}`);
      entry.operationPath = operationPath;
      try {
        await cloneCheckpoint(entry.checkpointPath, operationPath);
      } catch (error) {
        await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
        if (error instanceof CreatorWorkspaceError) throw error;
        throw new CreatorWorkspaceError(
          "CREATOR_WORKSPACE_POLICY_DENIED",
          "Clone workspace gagal.",
        );
      }
      try {
        await applyWorkspacePatch(operationPath, input.operations);
      } catch (error) {
        await rm(operationPath, { recursive: true, force: true }).catch(() => undefined);
        if (error instanceof CreatorWorkspaceError) throw error;
        throw new CreatorWorkspaceError(
          "CREATOR_WORKSPACE_POLICY_DENIED",
          "Patch manual ditolak kebijakan workspace.",
        );
      }
      await settleOperation(entry, operationPath, entry.manifest);
      return buildInfo(entry);
    } finally {
      entry.activeAbortController = null;
      entry.operationPath = "";
      entry.operationInFlight = false;
      release();
    }
  }

  async function stop(input: CreatorSessionAuth): Promise<void> {
    const entry = registry.get(input.sessionId);
    if (entry === undefined) return;
    if (entry.actorHash !== hashActor(input.actorId)) return;
    if (entry.scope !== normalizeScope(input.scope)) return;
    if (entry.status === "stopped") {
      await retryRemoval(entry);
      return;
    }
    if (entry.status === "stopping") return;
    await stopEntry(entry);
  }

  async function sweepExpired(at: Date = nowFn()): Promise<void> {
    await cleanupOrphans(at);
    for (const entry of [...registry.values()]) {
      if (entry.status === "stopped") {
        await retryRemoval(entry);
        continue;
      }
      if (entry.status === "stopping") continue;
      if (entry.operationInFlight) continue;
      if (at.getTime() - entry.lastActivityAt.getTime() >= CREATOR_WORKSPACE_LIMITS.idleMs) {
        await stopEntry(entry);
      }
    }
  }

  function dispose(): void {
    if (sweeperHandle !== null) {
      clearTimeoutFn(sweeperHandle);
      sweeperHandle = null;
    }
    const target = globalThis as typeof globalThis & {
      [CREATOR_WORKSPACE_MANAGER_KEY]?: CreatorWorkspaceManager;
    };
    for (const entry of registry.values()) entry.agentSession.dispose();
    if (target[CREATOR_WORKSPACE_MANAGER_KEY] === manager) {
      delete target[CREATOR_WORKSPACE_MANAGER_KEY];
    }
  }

  const manager: CreatorWorkspaceManager = {
    createSession,
    getSession,
    getAgentSession,
    disposeAgentSession,
    getQualityLedger,
    replaceQualityTestCases,
    recordQualityValidation,
    recordQualityEvaluation,
    recordQualityToolError,
    clearQualityToolErrors,
    invalidateQualityEvidence,
    readStablePackage,
    withStablePackage,
    executeShell,
    applyManualPatch,
    stop,
    sweepExpired,
    cleanupOrphans,
    dispose,
  };
  return manager;
}

export function getCreatorWorkspaceManager(): CreatorWorkspaceManager {
  const target = globalThis as typeof globalThis & {
    [CREATOR_WORKSPACE_MANAGER_KEY]?: CreatorWorkspaceManager;
  };
  const existing = target[CREATOR_WORKSPACE_MANAGER_KEY];
  if (existing !== undefined) return existing;
  const manager = createCreatorWorkspaceManager({ executor: () => createCreatorShellExecutor() });
  target[CREATOR_WORKSPACE_MANAGER_KEY] = manager;
  return manager;
}
