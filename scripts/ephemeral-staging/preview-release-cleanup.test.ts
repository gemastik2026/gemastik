import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { cleanupPreviewHost } from "./preview-release-cleanup.ts";
import { acquireHostLock, runLockFile } from "./runtime.ts";

const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA = "a".repeat(40);
const BASE = "d".repeat(40);

void test("cleanup rilis preview menghentikan QEMU, menghapus direktori run, dan melepas slot terverifikasi", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-cleanup-"));
  const stateRoot = path.join(root, "state");
  const workRoot = path.join(root, "work");
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(workRoot, { recursive: true });
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot, now: () => clock.value });
  queue.subscribePreview({
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    headSha: SHA,
    baseSha: BASE,
    targetBranch: "staging",
    headRepositoryId: REPO_ID,
    headRepository: REPO,
    isFork: false,
    actorId: 10,
    actorLogin: "reviewer",
    source: "label",
    now: clock.value,
  });
  for (const check of CONTRACT.requiredChecks) {
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA,
      checkName: check.name,
      passed: true,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: clock.value,
    });
  }
  const session = queue.reserveSession({
    kind: "preview",
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    candidateSha: SHA,
    baseSha: BASE,
    owner: "preview:142",
    hostLockOwner: "preview:142",
    hostLockRunKey: "preview-142",
    now: clock.value,
  });
  const ready = queue.markSessionReady({
    sessionId: session.id,
    generation: session.generation,
    platformHostname: "pr-142.preview.example.com",
    ppidHostname: "ppid-pr-142.preview.example.com",
    environment: "preview-pr-142",
    sessionTtlMs: 7_200_000,
    maxSessionTtlMs: 21_600_000,
    now: clock.value,
  });
  queue.activateRoutes(
    ready.id,
    ready.generation,
    [
      {
        hostname: "pr-142.preview.example.com",
        service: "platform",
        target: "http://10.200.0.2:3000",
      },
    ],
    clock.value,
  );
  acquireHostLock({
    stateRoot,
    runKey: session.hostLockRunKey,
    owner: session.hostLockOwner,
    ttlMs: 60_000,
    now: () => clock.value,
  });
  const vmName = `gemastik-preview-142-${String(session.generation)}-${SHA.slice(0, 8)}`;
  const runtimeDir = path.join(workRoot, vmName);
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(
    path.join(runtimeDir, ".preview-run.json"),
    JSON.stringify({ schemaVersion: 1, pid: 777, vmName }),
    "utf8",
  );
  const alive = new Set<number>([777]);
  const stopped: number[] = [];
  try {
    const result = await cleanupPreviewHost({
      stateRoot,
      workRoot,
      now: () => clock.value,
      processController: {
        isAlive: (pid) => alive.has(pid),
        stop: (pid) => {
          stopped.push(pid);
          alive.delete(pid);
          return Promise.resolve(true);
        },
      },
    });
    assert.equal(result.ok, true, result.residue.join("; "));
    assert.deepEqual(stopped, [777]);
    assert.deepEqual(result.removedProcesses, [777]);
    assert.equal(existsSync(runtimeDir), false);
    assert.equal(result.revokedRoutes, 1);
    assert.deepEqual(result.cleanedSessions, [ready.id]);
    assert.equal(result.lockRemoved, true);
    assert.equal(existsSync(runLockFile(stateRoot)), false);
    assert.equal(existsSync(result.evidenceFile), true);
    const check = new PreviewQueueStore({ stateRoot, now: () => clock.value });
    try {
      assert.equal(check.getSession(ready.id)?.status, "cleaned");
      assert.equal(check.getActiveSession(), null);
      assert.equal(check.isSlotBlocked(), false);
    } finally {
      check.close();
    }
    const again = await cleanupPreviewHost({
      stateRoot,
      workRoot,
      now: () => clock.value,
      processController: {
        isAlive: () => false,
        stop: () => Promise.resolve(true),
      },
    });
    assert.equal(again.ok, true);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("cleanup menolak residu tak dikenal dan marker rusak tanpa menghapus data asing", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-cleanup-residue-"));
  const stateRoot = path.join(root, "state");
  const workRoot = path.join(root, "work");
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(workRoot, { recursive: true });
  writeFileSync(path.join(workRoot, "bukan-preview"), "x", "utf8");
  const brokenDir = path.join(workRoot, "gemastik-preview-143-1-deadbeef");
  mkdirSync(brokenDir, { recursive: true });
  writeFileSync(path.join(brokenDir, ".preview-run.json"), "{rusak", "utf8");
  try {
    const result = await cleanupPreviewHost({
      stateRoot,
      workRoot,
      processController: {
        isAlive: () => false,
        stop: () => Promise.resolve(true),
      },
    });
    assert.equal(result.ok, false);
    assert.ok(result.residue.some((item) => item.startsWith("unexpected:bukan-preview")));
    assert.ok(result.residue.some((item) => item.startsWith("marker:gemastik-preview-143")));
    assert.equal(existsSync(path.join(workRoot, "bukan-preview")), true);
    assert.equal(existsSync(brokenDir), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
