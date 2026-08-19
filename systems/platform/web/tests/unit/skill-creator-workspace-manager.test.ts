import { AsyncLocalStorage } from "node:async_hooks";
import { describe, expect, it as vitestIt, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { access, chmod, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  CREATOR_WORKSPACE_LIMITS,
  CreatorWorkspaceError,
  type CreatorShellExecutionResult,
  type CreatorWorkspacePatchOperation,
  type CreatorWorkspaceSeedFile,
  type CreatorWorkspaceTarget,
} from "@/lib/skill-creator/workspace-contracts";
import { sha256 } from "@/lib/skills/checksum";
import * as policyModule from "../../lib/skill-creator/workspace-policy";
import type { ResourceScope } from "@/lib/skills/types";
import {
  createCreatorWorkspaceManager,
  getCreatorWorkspaceManager,
} from "../../lib/skill-creator/workspace-manager";

const START_MS = Date.UTC(2026, 7, 1, 0, 0, 0);

const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000001";
const SKILL_ID = "00000000-0000-4000-8000-000000000002";
const OTHER_INSTITUTION_ID = "00000000-0000-4000-8000-00000000000f";

const target: CreatorWorkspaceTarget = {
  agentId: "agent-1",
  skillId: SKILL_ID,
  packageId: null,
  baselineRevisionId: null,
  expectedLockVersion: 1,
};

const seedFiles: CreatorWorkspaceSeedFile[] = [
  { path: "SKILL.md", mimeType: "text/markdown", bytes: Buffer.from("# Skill\n") },
];

const seedInput = {
  actorId: "actor-1",
  scope: { kind: "platform" } as const,
  workflowRevisionId: WORKFLOW_REVISION_ID,
  target,
  seedFiles,
};

const auth = {
  actorId: "actor-1",
  scope: { kind: "platform" } as const,
  sessionId: "",
};

const otherActor = "actor-2";
const otherScope: ResourceScope = {
  kind: "institution",
  institutionId: OTHER_INSTITUTION_ID,
  institutionSlug: "other-institution",
};

type FakeExecutorInput = {
  operationPath: string;
  command: string;
  signal: AbortSignal;
};

type TestCleanupContext = {
  onTestFinished(handler: () => void | Promise<void>, timeout?: number): void;
};

const testContextStorage = new AsyncLocalStorage<TestCleanupContext>();

const it = (name: string, fn: () => unknown): void => {
  vitestIt(name, (context) => testContextStorage.run(context, fn));
};

function createFakeExecutor() {
  return {
    run: vi.fn(async (input: FakeExecutorInput): Promise<CreatorShellExecutionResult> => {
      void input;
      return okResult();
    }),
  };
}

function registerTestCleanup(manager: { dispose: () => void }, rootDir: string): void {
  const context = testContextStorage.getStore();
  if (context === undefined) throw new Error("Test cleanup must be registered inside a test.");
  context.onTestFinished(async () => {
    manager.dispose();
    await rm(rootDir, { recursive: true, force: true });
  });
}

function isOperationPath(rootDir: string, candidate: string): boolean {
  return candidate.startsWith(`${rootDir}${sep}`) && candidate.includes(`${sep}operation-`);
}

function okResult(overrides: Partial<CreatorShellExecutionResult> = {}): CreatorShellExecutionResult {
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    timedOut: false,
    resourceLimit: "none",
    ...overrides,
  };
}

function makeManager() {
  let nowMs = START_MS;
  const rootDir = mkdtempSync(join(tmpdir(), "creator-manager-test-"));
  const executor = createFakeExecutor();
  const manager = createCreatorWorkspaceManager({
    executor,
    clock: () => new Date(nowMs),
    rootDir,
  });
  registerTestCleanup(manager, rootDir);
  return {
    manager,
    rootDir,
    executor,
    setNow(ms: number) {
      nowMs = ms;
    },
  };
}

function bigSeed(count: number): CreatorWorkspaceSeedFile[] {
  return [
    { path: "SKILL.md", mimeType: "text/markdown", bytes: Buffer.from("# Skill\n") },
    ...Array.from({ length: count }, (_, i) => ({
      path: `files/f${i}.txt`,
      mimeType: "text/plain",
      bytes: Buffer.from(`content-${i}\n`, "utf8"),
    })),
  ];
}

function updateSkillOperation(overrides: Partial<CreatorWorkspacePatchOperation> = {}): CreatorWorkspacePatchOperation {
  return {
    kind: "update",
    path: "SKILL.md",
    beforeChecksum: "a".repeat(64),
    mimeType: "text/markdown",
    text: "# Skill edited\n",
    contentBase64: null,
    ...overrides,
  } as CreatorWorkspacePatchOperation;
}

describe("CreatorWorkspaceManager lifecycle and authorization", () => {
  it("creates a 128-bit opaque session with version 1 and no leaked path", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);
    expect(info.sessionId).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(info.snapshot.workspaceVersion).toBe(1);
    expect(JSON.stringify(info)).not.toContain(tmpdir());
    expect(info.snapshot.files.some((file) => file.path === "SKILL.md")).toBe(true);
  });

  it("rejects the wrong actor or scope even when the session ID is known", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);
    await expect(manager.getSession({ ...auth, actorId: otherActor, sessionId: info.sessionId }))
      .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
    await expect(manager.getSession({ ...auth, scope: otherScope, sessionId: info.sessionId }))
      .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
  });

  it("rejects stale versions before cloning or executing", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);
    await expect(manager.applyManualPatch({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 2,
      operations: [],
    })).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_CONFLICT" });
    expect(executor.run).not.toHaveBeenCalled();
  });

  it("reads a stable package for the owning actor at the expected version", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);

    const stable = await manager.readStablePackage({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
    });
    expect(stable.info.sessionId).toBe(info.sessionId);
    expect(stable.info.snapshot.workspaceVersion).toBe(1);
    expect(stable.files).toHaveLength(1);
    expect(stable.files[0]!.path).toBe("SKILL.md");
    expect(Buffer.from(stable.files[0]!.bytes).toString("utf8")).toBe("# Skill\n");
  });

  it("holds the stable checkpoint lease while the save callback is running", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);
    let callbackStarted!: () => void;
    let releaseCallback!: () => void;
    const started = new Promise<void>((resolve) => { callbackStarted = resolve; });
    const held = new Promise<void>((resolve) => { releaseCallback = resolve; });

    const save = manager.withStablePackage({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
    }, async (stable) => {
      callbackStarted();
      await held;
      return stable.info.snapshot.workspaceVersion;
    });
    await started;

    const patch = manager.applyManualPatch({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      operations: [updateSkillOperation({
        beforeChecksum: sha256(Buffer.from("# Skill\n")),
      })],
    });

    expect(await Promise.race([patch.then(() => true), Promise.resolve(false)])).toBe(false);
    releaseCallback();
    await expect(save).resolves.toBe(1);
    await expect(patch).resolves.toMatchObject({ snapshot: { workspaceVersion: 2 } });
  });

  it("rejects a stable package read at a stale version", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);
    await expect(manager.readStablePackage({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 2,
    })).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_CONFLICT" });
  });

  it("rejects a stable package read from the wrong owner", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);
    await expect(manager.readStablePackage({
      ...auth,
      actorId: otherActor,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
    })).rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
  });

  it("rejects getSession after stop", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);

    await manager.stop({ ...auth, sessionId: info.sessionId });

    await expect(manager.getSession({ ...auth, sessionId: info.sessionId }))
      .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
  });

  it("stores quality evidence and invalidates it after a promoted workspace change", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);
    const qualityCase = {
      id: crypto.randomUUID(),
      name: "respons contains PPID",
      prompt: "Jelaskan layanan PPID.",
      criteria: [{ kind: "contains" as const, value: "PPID" }],
    };

    expect(manager.getQualityLedger).toBeTypeOf("function");
    expect(manager.getQualityLedger!({ ...auth, sessionId: info.sessionId })).toMatchObject({
      testCases: [],
      testFingerprint: null,
      validation: null,
      evaluation: null,
    });

    manager.replaceQualityTestCases!({
      ...auth,
      sessionId: info.sessionId,
      testCases: [qualityCase],
      testFingerprint: "test-fingerprint",
    });
    manager.recordQualityValidation!({
      ...auth,
      sessionId: info.sessionId,
      rootChecksum: info.snapshot.rootChecksum,
      result: { status: "valid", errors: [], warnings: [] },
    });
    manager.recordQualityEvaluation!({
      ...auth,
      sessionId: info.sessionId,
      rootChecksum: info.snapshot.rootChecksum,
      testFingerprint: "test-fingerprint",
      results: [],
    });
    expect(manager.getQualityLedger!({ ...auth, sessionId: info.sessionId })).toMatchObject({
      testFingerprint: "test-fingerprint",
      validation: { rootChecksum: info.snapshot.rootChecksum },
      evaluation: { rootChecksum: info.snapshot.rootChecksum, testFingerprint: "test-fingerprint" },
    });

    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      await writeFile(join(operationPath, "changed.txt"), "changed", "utf8");
      return okResult();
    });
    await manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "printf changed > changed.txt",
      signal: new AbortController().signal,
    });

    expect(manager.getQualityLedger!({ ...auth, sessionId: info.sessionId })).toMatchObject({
      testCases: [qualityCase],
      validation: null,
      evaluation: null,
    });

    await manager.stop({ ...auth, sessionId: info.sessionId });
    expect(() => manager.getQualityLedger!({ ...auth, sessionId: info.sessionId }))
      .toThrowError("Sesi workspace tidak ditemukan.");
  });
});

describe("CreatorWorkspaceManager shell promotion and atomicity", () => {
  it("persists shell writes across two commands", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);

    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      await writeFile(join(operationPath, "notes.txt"), "persisted", "utf8");
      return okResult();
    });
    const first = await manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "printf persisted > notes.txt",
      signal: new AbortController().signal,
    });
    expect(first.promoted).toBe(true);
    expect(first.workspaceVersion).toBe(2);

    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      const content = await readFile(join(operationPath, "notes.txt"), "utf8");
      return okResult({ stdout: content });
    });
    const second = await manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 2,
      command: "cat notes.txt",
      signal: new AbortController().signal,
    });
    expect(second.execution.stdout).toBe("persisted");
    expect(second.workspaceVersion).toBe(2);

    const latest = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(latest.snapshot.files.some((file) => file.path === "notes.txt")).toBe(true);
  });

  it("preserves the stable checksum and version when a command fails", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);
    const baseline = await manager.getSession({ ...auth, sessionId: info.sessionId });

    executor.run.mockResolvedValueOnce(okResult({ exitCode: 2 }));
    const outcome = await manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "exit 2",
      signal: new AbortController().signal,
    });
    expect(outcome.promoted).toBe(false);
    expect(outcome.workspaceVersion).toBe(1);
    expect(outcome.rootChecksum).toBe(baseline.snapshot.rootChecksum);

    const after = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(after.snapshot.workspaceVersion).toBe(1);
    expect(after.snapshot.rootChecksum).toBe(baseline.snapshot.rootChecksum);
  });

  it("keeps the version for a no-op promotion whose content matches the checkpoint", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);

    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      await writeFile(join(operationPath, "SKILL.md"), "# Skill\n", "utf8");
      return okResult();
    });
    const outcome = await manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "true",
      signal: new AbortController().signal,
    });
    expect(outcome.promoted).toBe(false);
    expect(outcome.workspaceVersion).toBe(1);

    const after = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(after.snapshot.workspaceVersion).toBe(1);
  });

  it("rejects special files written by the shell and keeps the stable checkpoint", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);
    const baseline = await manager.getSession({ ...auth, sessionId: info.sessionId });

    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      await symlink(join(operationPath, "SKILL.md"), join(operationPath, "link.txt"));
      return okResult();
    });
    const outcome = await manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "ln -s SKILL.md link.txt",
      signal: new AbortController().signal,
    });
    expect(outcome.promoted).toBe(false);
    expect(outcome.workspaceVersion).toBe(1);
    expect(outcome.rootChecksum).toBe(baseline.snapshot.rootChecksum);
    expect(outcome.errorCode).toBe("CREATOR_WORKSPACE_POLICY_DENIED");

    const after = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(after.snapshot.workspaceVersion).toBe(1);
    expect(after.snapshot.rootChecksum).toBe(baseline.snapshot.rootChecksum);
  });

  it("cleans the operation dir and keeps the stable checkpoint when cloning fails", async () => {
    const { manager, rootDir, executor } = makeManager();
    const info = await manager.createSession(seedInput);
    const baseline = await manager.getSession({ ...auth, sessionId: info.sessionId });

    const cloneError = new CreatorWorkspaceError("CREATOR_WORKSPACE_POLICY_DENIED", "Clone gagal.");
    const originalCloneCheckpoint = policyModule.cloneCheckpoint;
    const spy = vi.spyOn(policyModule, "cloneCheckpoint").mockImplementation(async (source, destination) => {
      if (isOperationPath(rootDir, destination)) throw cloneError;
      return originalCloneCheckpoint(source, destination);
    });
    let outcome: Awaited<ReturnType<typeof manager.executeShell>>;
    try {
      outcome = await manager.executeShell({
        ...auth,
        sessionId: info.sessionId,
        expectedWorkspaceVersion: 1,
        command: "true",
        signal: new AbortController().signal,
      });
    } finally {
      spy.mockRestore();
    }

    expect(outcome.promoted).toBe(false);
    expect(outcome.workspaceVersion).toBe(1);
    expect(outcome.rootChecksum).toBe(baseline.snapshot.rootChecksum);
    expect(outcome.errorCode).toBe("CREATOR_WORKSPACE_POLICY_DENIED");
    expect(executor.run).not.toHaveBeenCalled();

    const sessionRoot = join(
      rootDir,
      (await readdir(rootDir)).find((name) => /^creator-session-/.test(name))!,
    );
    expect((await readdir(sessionRoot)).some((name) => /^operation-/.test(name))).toBe(false);
  });
});

describe("CreatorWorkspaceManager manual patches and stop", () => {
  it("rejects a manual patch whose beforeChecksum is stale without changing the checkpoint", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);

    await expect(manager.applyManualPatch({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      operations: [updateSkillOperation()],
    })).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });

    const after = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(after.snapshot.workspaceVersion).toBe(1);
    expect(after.snapshot.rootChecksum).toBe(info.snapshot.rootChecksum);
  });

  it("throws when a manual patch turns SKILL.md binary and keeps the checkpoint unchanged", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession(seedInput);
    const baseline = await manager.getSession({ ...auth, sessionId: info.sessionId });

    await expect(manager.applyManualPatch({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      operations: [{
        kind: "update",
        path: "SKILL.md",
        beforeChecksum: sha256(new TextEncoder().encode("# Skill\n")),
        mimeType: "application/octet-stream",
        text: null,
        contentBase64: Buffer.from(new Uint8Array([0xff, 0xfe, 0xfd, 0x01, 0x00, 0x7f])).toString("base64"),
      }],
    })).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });

    const after = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(after.snapshot.workspaceVersion).toBe(1);
    expect(after.snapshot.rootChecksum).toBe(baseline.snapshot.rootChecksum);
  });

  it("throws when the settle scan rejects a manual patch and keeps the checkpoint unchanged", async () => {
    const { manager, rootDir } = makeManager();
    const info = await manager.createSession(seedInput);
    const baseline = await manager.getSession({ ...auth, sessionId: info.sessionId });
    const scanError = new CreatorWorkspaceError("CREATOR_WORKSPACE_POLICY_DENIED", "Konten biner ditolak.");
    const originalScanWorkspace = policyModule.scanWorkspace;
    const spy = vi.spyOn(policyModule, "scanWorkspace").mockImplementation(async (root, options) => {
      if (isOperationPath(rootDir, root)) throw scanError;
      return originalScanWorkspace(root, options);
    });
    try {
      await expect(manager.applyManualPatch({
        ...auth,
        sessionId: info.sessionId,
        expectedWorkspaceVersion: 1,
        operations: [{
          kind: "update",
          path: "SKILL.md",
          beforeChecksum: sha256(new TextEncoder().encode("# Skill\n")),
          mimeType: "text/markdown",
          text: "# Skill edited\n",
          contentBase64: null,
        }],
      })).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });
    } finally {
      spy.mockRestore();
    }

    const after = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(after.snapshot.workspaceVersion).toBe(1);
    expect(after.snapshot.rootChecksum).toBe(baseline.snapshot.rootChecksum);
  });

  it("aborts the in-flight shell when the session is stopped", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);

    let receivedSignal: AbortSignal | null = null;
    executor.run.mockImplementationOnce(async ({ signal }) => {
      receivedSignal = signal;
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return okResult({ exitCode: null, timedOut: true });
    });

    const pending = manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "sleep 999",
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(receivedSignal).not.toBeNull());

    await manager.stop({ ...auth, sessionId: info.sessionId });
    expect(receivedSignal!.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ promoted: false, workspaceVersion: 1 });
  });
});

describe("CreatorWorkspaceManager cleanup and isolation", () => {
  it("expires an idle session after the 30-minute idle TTL", async () => {
    const { manager, setNow } = makeManager();
    const info = await manager.createSession(seedInput);

    setNow(START_MS + CREATOR_WORKSPACE_LIMITS.idleMs + 60_000);
    await manager.sweepExpired();

    await expect(manager.getSession({ ...auth, sessionId: info.sessionId }))
      .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
  });

  it("loses the in-memory session across restart and cleans its stale ephemeral root", async () => {
    const { manager, rootDir, executor } = makeManager();
    const info = await manager.createSession(seedInput);
    const oldRootName = (await readdir(rootDir)).find((name) => /^creator-session-/.test(name));
    expect(oldRootName).toBeTruthy();
    const oldRoot = join(rootDir, oldRootName!);
    const stale = START_MS - CREATOR_WORKSPACE_LIMITS.idleMs - 60_000;
    await utimes(oldRoot, new Date(stale), new Date(stale));
    manager.dispose();

    const restarted = createCreatorWorkspaceManager({
      executor,
      clock: () => new Date(START_MS),
      rootDir,
      startSweeper: false,
    });
    registerTestCleanup(restarted, rootDir);
    await restarted.createSession(seedInput);

    await expect(access(oldRoot)).rejects.toThrow();
    await expect(restarted.getSession({ ...auth, sessionId: info.sessionId }))
      .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });
  });

  it("does not sweep a session while a shell is in flight", async () => {
    const { manager, executor, setNow } = makeManager();
    const info = await manager.createSession(seedInput);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let receivedSignal: AbortSignal | null = null;
    executor.run.mockImplementationOnce(async ({ signal }) => {
      receivedSignal = signal;
      await gate;
      return okResult();
    });
    const pending = manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "sleep 999",
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(receivedSignal).not.toBeNull());

    setNow(START_MS + CREATOR_WORKSPACE_LIMITS.idleMs + 60_000);
    await manager.sweepExpired();

    expect(receivedSignal!.aborted).toBe(false);

    release();
    await expect(pending).resolves.toMatchObject({ promoted: false, workspaceVersion: 1 });

    const after = await manager.getSession({ ...auth, sessionId: info.sessionId });
    expect(after.snapshot.workspaceVersion).toBe(1);
  });

  it("does not sweep a session while a stable-package callback is in flight", async () => {
    const { manager, setNow } = makeManager();
    const info = await manager.createSession(seedInput);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let callbackStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      callbackStarted = resolve;
    });
    const pending = manager.withStablePackage({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
    }, async (stable) => {
      callbackStarted();
      await gate;
      return stable.info.snapshot.workspaceVersion;
    });
    await started;

    setNow(START_MS + CREATOR_WORKSPACE_LIMITS.idleMs + 60_000);
    const sweep = manager.sweepExpired();
    const sweepCompletedWhileCallbackHeld = await Promise.race([
      sweep.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_000)),
    ]);
    release();

    await expect(pending).resolves.toBe(1);
    await sweep;
    expect(sweepCompletedWhileCallbackHeld).toBe(true);
    await expect(manager.getSession({ ...auth, sessionId: info.sessionId }))
      .resolves.toMatchObject({ snapshot: { workspaceVersion: 1 } });
  });

  it("removes the session root when seeding fails", async () => {
    const { manager, rootDir } = makeManager();

    await expect(manager.createSession({
      ...seedInput,
      seedFiles: [
        { path: "SKILL.md", mimeType: "text/markdown", bytes: Buffer.from([0xff, 0xfe, 0xfd, 0x00, 0x01]) },
      ],
    })).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_POLICY_DENIED" });

    const names = await readdir(rootDir);
    expect(names.some((name) => /^creator-session-/.test(name))).toBe(false);
  });

  it("dispose clears the sweeper and is idempotent", async () => {
    const clearTimeoutFn = vi.fn();
    const setTimeoutFn = vi.fn(() => 42);
    const rootDir = mkdtempSync(join(tmpdir(), "creator-manager-test-"));
    const executor = createFakeExecutor();
    const manager = createCreatorWorkspaceManager({
      executor,
      clock: () => new Date(START_MS),
      rootDir,
      setTimeout: setTimeoutFn,
      clearTimeout: clearTimeoutFn,
    });
    registerTestCleanup(manager, rootDir);
    await manager.createSession(seedInput);

    expect(setTimeoutFn).toHaveBeenCalled();
    manager.dispose();
    expect(clearTimeoutFn).toHaveBeenCalledWith(42);
    manager.dispose();
    expect(clearTimeoutFn).toHaveBeenCalledTimes(1);
  });

  it("dispose clears the shared process singleton", () => {
    const first = getCreatorWorkspaceManager();
    first.dispose();
    const second = getCreatorWorkspaceManager();
    try {
      expect(second).not.toBe(first);
    } finally {
      second.dispose();
    }
  });

  it("never leaks raw ENOENT or tmp dir paths when reads race a stop", async () => {
    const { manager } = makeManager();
    const info = await manager.createSession({ ...seedInput, seedFiles: bigSeed(32) });

    const reads = Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0
        ? manager.getSession({ ...auth, sessionId: info.sessionId })
        : manager.readStablePackage({
            ...auth,
            sessionId: info.sessionId,
            expectedWorkspaceVersion: 1,
          }),
    );
    const stopPromise = manager.stop({ ...auth, sessionId: info.sessionId });
    const settled = await Promise.allSettled([stopPromise, ...reads]);

    for (const result of settled) {
      if (result.status === "fulfilled") continue;
      expect(result.reason).toBeInstanceOf(CreatorWorkspaceError);
      expect(result.reason.message).not.toContain(tmpdir());
      expect(result.reason.message).not.toMatch(/ENOENT|no such file or directory/i);
    }
  });

  it("never leaks raw ENOENT or tmp dir paths when reads race a promotion", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession({ ...seedInput, seedFiles: bigSeed(32) });

    let releaseExec!: () => void;
    const execGate = new Promise<void>((resolve) => {
      releaseExec = resolve;
    });
    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      await rm(join(operationPath, "files"), { recursive: true, force: true });
      await execGate;
      return okResult();
    });
    const exec = manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "true",
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(executor.run).toHaveBeenCalled());

    const reads = Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0
        ? manager.getSession({ ...auth, sessionId: info.sessionId })
        : manager.readStablePackage({
            ...auth,
            sessionId: info.sessionId,
            expectedWorkspaceVersion: 1,
          }),
    );
    releaseExec();
    const settled = await Promise.allSettled([exec, ...reads]);

    for (const result of settled) {
      if (result.status === "fulfilled") continue;
      expect(result.reason).toBeInstanceOf(CreatorWorkspaceError);
      expect(result.reason.message).not.toContain(tmpdir());
      expect(result.reason.message).not.toMatch(/ENOENT|no such file or directory/i);
    }
  });

  it("isolates checkpoints so one session cannot see another session's files", async () => {
    const { manager, executor } = makeManager();
    const first = await manager.createSession(seedInput);

    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      await writeFile(join(operationPath, "notes.txt"), "from first", "utf8");
      return okResult();
    });
    await manager.executeShell({
      ...auth,
      sessionId: first.sessionId,
      expectedWorkspaceVersion: 1,
      command: "true",
      signal: new AbortController().signal,
    });

    const second = await manager.createSession({ ...seedInput, actorId: "actor-2" });
    executor.run.mockImplementationOnce(async ({ operationPath }) => {
      return okResult({ stdout: (await readdir(operationPath)).sort().join(",") });
    });
    const outcome = await manager.executeShell({
      ...auth,
      actorId: "actor-2",
      sessionId: second.sessionId,
      expectedWorkspaceVersion: 1,
      command: "ls",
      signal: new AbortController().signal,
    });
    expect(outcome.execution.stdout).not.toContain("notes.txt");

    const secondSnapshot = await manager.getSession({
      ...auth,
      actorId: "actor-2",
      sessionId: second.sessionId,
    });
    expect(secondSnapshot.snapshot.files.some((file) => file.path === "notes.txt")).toBe(false);
  });

  it("retries a session removal that failed on the previous sweep", async () => {
    const { manager, setNow, rootDir } = makeManager();
    const info = await manager.createSession(seedInput);
    const sessionRoot = join(
      rootDir,
      (await readdir(rootDir)).find((name) => /^creator-session-/.test(name))!,
    );

    setNow(START_MS + CREATOR_WORKSPACE_LIMITS.idleMs + 60_000);

    await chmod(sessionRoot, 0o500);
    await manager.sweepExpired();
    await expect(access(sessionRoot)).resolves.toBeUndefined();
    await expect(manager.getSession({ ...auth, sessionId: info.sessionId }))
      .rejects.toMatchObject({ code: "CREATOR_SESSION_GONE" });

    await chmod(sessionRoot, 0o700);
    await manager.sweepExpired();
    await expect(access(sessionRoot)).rejects.toThrow();
  });

  it("removes stale orphan dirs at startup but keeps recent ones", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "creator-manager-test-"));
    await mkdir(join(rootDir, "creator-session-stale"));
    await mkdir(join(rootDir, "creator-session-recent"));
    const stale = START_MS - CREATOR_WORKSPACE_LIMITS.idleMs - 60_000;
    await utimes(join(rootDir, "creator-session-stale"), new Date(stale), new Date(stale));
    await utimes(join(rootDir, "creator-session-recent"), new Date(START_MS), new Date(START_MS));

    const executor = createFakeExecutor();
    const manager = createCreatorWorkspaceManager({
      executor,
      clock: () => new Date(START_MS),
      rootDir,
    });
    registerTestCleanup(manager, rootDir);
    await manager.createSession(seedInput);

    const names = await readdir(rootDir);
    expect(names).not.toContain("creator-session-stale");
    expect(names).toContain("creator-session-recent");
    expect(names.some((name) => /^creator-session-/.test(name))).toBe(true);
  });

  it("serializes concurrent shell operations on the same session", async () => {
    const { manager, executor } = makeManager();
    const info = await manager.createSession(seedInput);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let calls = 0;
    executor.run.mockImplementation(async ({ operationPath }) => {
      calls += 1;
      if (calls === 1) {
        await firstGate;
        return okResult();
      }
      return okResult({ stdout: (await readdir(operationPath)).sort().join(",") });
    });

    const first = manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "true",
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(calls).toBe(1));

    const second = manager.executeShell({
      ...auth,
      sessionId: info.sessionId,
      expectedWorkspaceVersion: 1,
      command: "ls",
      signal: new AbortController().signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(calls).toBe(1);

    releaseFirst();
    const [firstOutcome, secondOutcome] = await Promise.all([first, second]);
    expect(firstOutcome.promoted).toBe(false);
    expect(firstOutcome.workspaceVersion).toBe(1);
    expect(secondOutcome.execution.stdout).toBe("SKILL.md");
    expect(calls).toBe(2);
  });
});
