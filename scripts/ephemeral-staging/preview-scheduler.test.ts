import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { PreviewError, PreviewQueueStore } from "./preview-queue.ts";
import { PreviewScheduler } from "./preview-scheduler.ts";
import type { PreviewPermissionRequest } from "./preview-scheduler.ts";
import {
  releasePreviewSessionLock,
  readPreviewHostLock,
  previewLockMatchesSession,
} from "./preview-runtime.ts";
import type {
  PreviewHostInspection,
  PreviewRuntimeAdapter,
  PreviewStartInput,
  PreviewStartResult,
  PreviewStopInput,
  PreviewStopResult,
} from "./preview-runtime.ts";
import { runLockFile } from "./runtime.ts";

const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const BASE = "d".repeat(40);

class FakeRuntime implements PreviewRuntimeAdapter {
  readonly starts: PreviewStartInput[] = [];
  readonly stops: PreviewStopInput[] = [];
  activeStack: { sessionId: number; generation: number; sha: string } | null = null;
  concurrent = 0;
  maxConcurrent = 0;
  startMode: "ok" | "fail" | "unhealthy" = "ok";
  pendingStart = false;
  stopMode: "ok" | "fail" = "ok";
  inspectResult: PreviewHostInspection = {
    empty: true,
    residualResources: [],
    liveProcesses: [],
    errors: [],
  };

  start(input: PreviewStartInput): Promise<PreviewStartResult> {
    this.starts.push(input);
    if (this.activeStack) throw new Error("stack kedua terdeteksi");
    if (this.startMode === "fail") {
      return Promise.resolve({
        ok: false,
        platformHealthy: false,
        ppidHealthy: false,
        ingressIdentityVerified: false,
        failureReason: "build gagal",
      });
    }
    if (this.startMode === "unhealthy") {
      return Promise.resolve({
        ok: true,
        platformHealthy: true,
        ppidHealthy: false,
        ingressIdentityVerified: false,
        platformTarget: "http://10.0.0.2:3000",
        ppidTarget: "http://10.0.0.2:4000",
      });
    }
    this.activeStack = {
      sessionId: input.session.id,
      generation: input.session.generation,
      sha: input.session.candidateSha,
    };
    this.concurrent += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.concurrent);
    if (this.pendingStart) {
      return new Promise<PreviewStartResult>((resolve) => {
        input.signal?.addEventListener(
          "abort",
          () => {
            resolve({
              ok: false,
              platformHealthy: false,
              ppidHealthy: false,
              ingressIdentityVerified: false,
              failureReason: "Provisioning preview dibatalkan",
            });
          },
          { once: true },
        );
      });
    }
    return Promise.resolve({
      ok: true,
      platformHealthy: true,
      ppidHealthy: true,
      ingressIdentityVerified: true,
      platformTarget: `http://10.0.0.${String(input.session.prNumber ?? 1)}:3000`,
      ppidTarget: `http://10.0.0.${String(input.session.prNumber ?? 1)}:4000`,
      deploymentId: 1000 + input.session.id,
    });
  }

  stop(input: PreviewStopInput): Promise<PreviewStopResult> {
    this.stops.push(input);
    if (this.stopMode === "fail") {
      return Promise.resolve({
        ok: false,
        verifiedEmpty: false,
        residue: ["container:tersisa"],
        protectedIntact: true,
      });
    }
    this.activeStack = null;
    this.concurrent -= 1;
    return Promise.resolve({ ok: true, verifiedEmpty: true, residue: [] });
  }

  inspect(): Promise<PreviewHostInspection> {
    return Promise.resolve(this.inspectResult);
  }
}

interface Setup {
  root: string;
  clock: { value: Date };
  queue: PreviewQueueStore;
  runtime: FakeRuntime;
  scheduler: PreviewScheduler;
  authorize: (request: PreviewPermissionRequest) => Promise<boolean>;
  close: () => void;
}

function setup(
  options: {
    contract?: PreviewContract;
    authorize?: (request: PreviewPermissionRequest) => Promise<boolean>;
    hostLockTtlMs?: number;
  } = {},
): Setup {
  const root = mkdtempSync(path.join(tmpdir(), "preview-scheduler-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const contract = options.contract ?? CONTRACT;
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const runtime = new FakeRuntime();
  const authorize = options.authorize ?? (() => Promise.resolve(true));
  const scheduler = new PreviewScheduler({
    queue,
    contract,
    runtime,
    stateRoot: root,
    now: () => clock.value,
    hostLockTtlMs: options.hostLockTtlMs ?? 30 * 60 * 1000,
    authorizeActor: authorize,
  });
  return {
    root,
    clock,
    queue,
    runtime,
    scheduler,
    authorize,
    close: () => {
      queue.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function advance(clock: { value: Date }, ms: number): void {
  clock.value = new Date(clock.value.getTime() + ms);
}

function subscribePr(
  queue: PreviewQueueStore,
  prNumber: number,
  sha: string,
  clock: { value: Date },
  options: { isFork?: boolean; source?: "label" | "command" } = {},
): void {
  queue.subscribePreview({
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber,
    headSha: sha,
    baseSha: BASE,
    targetBranch: "staging",
    headRepositoryId: options.isFork ? 999 : REPO_ID,
    headRepository: options.isFork ? "fork/gemastik" : REPO,
    isFork: options.isFork ?? false,
    actorId: 10,
    actorLogin: "reviewer",
    source: options.source ?? "label",
    now: clock.value,
  });
}

function validatePr(
  queue: PreviewQueueStore,
  prNumber: number,
  sha: string,
  clock: { value: Date },
  passed = true,
): void {
  for (const check of CONTRACT.requiredChecks) {
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber,
      headSha: sha,
      checkName: check.name,
      passed,
      failureReason: passed ? undefined : "unit test gagal",
      runUrl: "https://github.com/gemastik2026/gemastik/actions/runs/9",
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: clock.value,
    });
  }
}

void test("dua PR dan nightly siap hampir bersamaan hanya menghasilkan satu stack dan nightly didahulukan", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    advance(ctx.clock, 1000);
    subscribePr(ctx.queue, 143, SHA_B, ctx.clock);
    validatePr(ctx.queue, 143, SHA_B, ctx.clock);
    advance(ctx.clock, 1000);
    const reservation = ctx.queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 700,
      runAttempt: 1,
      candidateSha: SHA_C,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    const first = await ctx.scheduler.tick();
    assert.equal(first.started?.kind, "nightly");
    assert.equal(ctx.runtime.starts.length, 0);
    assert.ok(first.active);
    assert.equal(first.active.kind, "nightly");
    assert.equal(first.active.id, ctx.queue.getNightlyReservation(REPO_ID, 700, 1)?.sessionId);
    assert.equal(reservation.created, true);
    assert.equal(ctx.queue.getNightlyReservation(REPO_ID, 700, 1)?.status, "granted");
    const lock = readPreviewHostLock(ctx.root);
    assert.ok(lock);
    assert.equal(lock.owner, "broker:700-1");
    const nightlySession = ctx.queue.getActiveSession();
    assert.ok(nightlySession);
    ctx.queue.activateNightlyProvision({
      repositoryId: REPO_ID,
      runId: 700,
      runAttempt: 1,
      candidateSha: SHA_C,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    advance(ctx.clock, 1000);
    await ctx.scheduler.tick();
    assert.equal(ctx.queue.getActiveSession()?.kind, "nightly");
    assert.equal(ctx.runtime.starts.length, 0);
    const finalized = ctx.queue.finalizeNightlyCleanup({
      repositoryId: REPO_ID,
      runId: 700,
      runAttempt: 1,
      ok: true,
      now: ctx.clock.value,
    });
    assert.ok(finalized);
    releasePreviewSessionLock(ctx.root, nightlySession);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 1);
    assert.equal(ctx.runtime.starts[0]?.session.prNumber, 142);
    assert.equal(ctx.runtime.maxConcurrent, 1);
    advance(ctx.clock, 1000);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 1);
    ctx.queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: ctx.clock.value,
    });
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 2);
    assert.equal(ctx.runtime.starts[1]?.session.prNumber, 143);
    assert.equal(ctx.runtime.maxConcurrent, 1);
    assert.equal(ctx.runtime.stops.length, 1);
  } finally {
    ctx.close();
  }
});

void test("takeover maintainer menggantikan preview dan event berulang tidak menggandakan", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.activeStack?.sha, SHA_A);
    advance(ctx.clock, 1000);
    subscribePr(ctx.queue, 143, SHA_B, ctx.clock);
    validatePr(ctx.queue, 143, SHA_B, ctx.clock);
    const takeover = ctx.queue.requestTakeover({
      repositoryId: REPO_ID,
      prNumber: 143,
      actorId: 5,
      actorLogin: "maintainer",
      isMaintainer: true,
      now: ctx.clock.value,
    });
    assert.equal(takeover.created, true);
    const repeated = ctx.queue.requestTakeover({
      repositoryId: REPO_ID,
      prNumber: 143,
      actorId: 5,
      actorLogin: "maintainer",
      isMaintainer: true,
      now: ctx.clock.value,
    });
    assert.equal(repeated.created, false);
    assert.equal(ctx.queue.pendingTakeovers().length, 1);
    assert.throws(
      () =>
        ctx.queue.requestTakeover({
          repositoryId: REPO_ID,
          prNumber: 143,
          actorId: 9,
          actorLogin: "writer",
          isMaintainer: false,
          now: ctx.clock.value,
        }),
      PreviewError,
    );
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.stops.length, 1);
    assert.equal(ctx.runtime.stops[0]?.session.prNumber, 142);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.active, false);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 143)?.active, true);
    await ctx.scheduler.tick();
    const takeoverStack = ctx.runtime.activeStack;
    assert.ok(takeoverStack);
    assert.equal(takeoverStack.sha, SHA_B);
    const takeoverStarted = ctx.runtime.starts.at(-1);
    assert.ok(takeoverStarted);
    assert.equal(takeoverStarted.session.owner, "preview:143:takeover");
  } finally {
    ctx.close();
  }
});

void test("takeover saat nightly aktif tidak menghentikan nightly dan hak memotong batal setelah sesi berubah", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    advance(ctx.clock, 1000);
    subscribePr(ctx.queue, 143, SHA_B, ctx.clock);
    validatePr(ctx.queue, 143, SHA_B, ctx.clock);
    ctx.queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 701,
      runAttempt: 1,
      candidateSha: SHA_C,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
    const nightlyActive = ctx.queue.getActiveSession();
    assert.ok(nightlyActive);
    assert.equal(nightlyActive.kind, "nightly");
    const stopsBefore = ctx.runtime.stops.length;
    ctx.queue.requestTakeover({
      repositoryId: REPO_ID,
      prNumber: 143,
      actorId: 5,
      actorLogin: "maintainer",
      isMaintainer: true,
      now: ctx.clock.value,
    });
    advance(ctx.clock, 1000);
    await ctx.scheduler.tick();
    assert.equal(ctx.queue.getActiveSession()?.kind, "nightly");
    assert.equal(ctx.runtime.stops.length, stopsBefore);
    ctx.queue.finalizeNightlyCleanup({
      repositoryId: REPO_ID,
      runId: 701,
      runAttempt: 1,
      ok: true,
      now: ctx.clock.value,
    });
    releasePreviewSessionLock(ctx.root, nightlyActive);
    await ctx.scheduler.tick();
    const started = ctx.runtime.starts.at(-1);
    assert.ok(started);
    assert.equal(started.session.prNumber, 143);
    assert.equal(started.session.owner, "preview:143");
    assert.equal(ctx.queue.pendingTakeovers().length, 0);
  } finally {
    ctx.close();
  }
});

void test("push berturut-turut hanya mengganti stack setelah SHA terbaru lolos dan gagal tidak mengganggu preview aktif", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    const initialSession = ctx.queue.getActiveSession();
    const initialExpiry = ctx.queue.getSubscription(REPO_ID, 142)?.expiresAt;
    assert.ok(initialSession);
    assert.equal(ctx.runtime.activeStack?.sha, SHA_A);
    advance(ctx.clock, 1000);
    ctx.queue.recordPush({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_B,
      baseSha: BASE,
      headRepositoryId: REPO_ID,
      headRepository: REPO,
      isFork: false,
      targetBranch: "staging",
      actorId: 10,
      actorLogin: "reviewer",
      now: ctx.clock.value,
    });
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.stops.length, 0);
    const stackAfterPush = ctx.runtime.activeStack;
    assert.ok(stackAfterPush);
    assert.equal(stackAfterPush.sha, SHA_A);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
    validatePr(ctx.queue, 142, SHA_B, ctx.clock, false);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.stops.length, 0);
    const stackAfterFailure = ctx.runtime.activeStack;
    assert.ok(stackAfterFailure);
    assert.equal(stackAfterFailure.sha, SHA_A);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_failed");
    advance(ctx.clock, 1000);
    validatePr(ctx.queue, 142, SHA_B, ctx.clock, true);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_passed");
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.stops.length, 1);
    assert.equal(ctx.runtime.stops[0]?.session.candidateSha, SHA_A);
    await ctx.scheduler.tick();
    const stackAfterReplace = ctx.runtime.activeStack;
    assert.ok(stackAfterReplace);
    assert.equal(stackAfterReplace.sha, SHA_B);
    const nextSession = ctx.queue.getActiveSession();
    assert.ok(nextSession);
    assert.ok(nextSession.generation > initialSession.generation);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.expiresAt, initialExpiry);
  } finally {
    ctx.close();
  }
});

void test("TTL, extend, idle, dan streaming dihitung dalam UTC tanpa mereset batas sesi", async () => {
  const ctx = setup({ hostLockTtlMs: 6 * 60 * 60 * 1000 });
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    let subscription = ctx.queue.getSubscription(REPO_ID, 142);
    assert.ok(subscription);
    assert.equal(subscription.expiresAt, new Date("2026-01-01T02:00:00Z").toISOString());
    assert.equal(subscription.maxExpiresAt, new Date("2026-01-01T06:00:00Z").toISOString());
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.expiresAt, subscription.expiresAt);
    advance(ctx.clock, 60 * 60 * 1000);
    const extended = ctx.queue.extendPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      actorId: 10,
      actorLogin: "reviewer",
      extendMs: CONTRACT.extendTtlMs,
      now: ctx.clock.value,
    });
    assert.equal(extended.expiresAt, new Date("2026-01-01T03:00:00Z").toISOString());
    const session = ctx.queue.getActiveSession();
    assert.ok(session);
    advance(ctx.clock, 10 * 60 * 1000);
    assert.equal(
      ctx.queue.recordStreamActivity({
        sessionId: session.id,
        generation: session.generation,
        streamId: "stream-1",
        now: ctx.clock.value,
      }),
      true,
    );
    advance(ctx.clock, 20 * 60 * 1000);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.stops.length, 0);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.active, true);
    advance(ctx.clock, 11 * 60 * 1000);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.stops.length, 1);
    assert.equal(ctx.runtime.stops[0]?.session.stopReason, "idle");
    subscription = ctx.queue.getSubscription(REPO_ID, 142);
    assert.equal(subscription?.active, false);
    const outbox = ctx.queue.listPendingOutbox().map((entry) => entry.dedupeKey);
    assert.ok(outbox.some((key) => key.startsWith("label:remove:")));
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 1);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.active, false);
  } finally {
    ctx.close();
  }
});

void test("cleanup gagal memblokir slot sampai operator memverifikasi cleanup ulang", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    advance(ctx.clock, 1000);
    subscribePr(ctx.queue, 143, SHA_B, ctx.clock);
    validatePr(ctx.queue, 143, SHA_B, ctx.clock);
    ctx.queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: ctx.clock.value,
    });
    ctx.runtime.stopMode = "fail";
    await ctx.scheduler.tick();
    assert.equal(ctx.queue.isSlotBlocked(), true);
    const blocked = await ctx.scheduler.tick();
    assert.equal(blocked.started, null);
    assert.equal(ctx.runtime.starts.length, 1);
    assert.equal(
      ctx.queue.listRoutes().every((route) => route.state === "revoked"),
      true,
    );
    ctx.runtime.stopMode = "ok";
    const retried = await ctx.scheduler.retryBlockedCleanup();
    assert.equal(retried.ok, true);
    assert.equal(ctx.queue.isSlotBlocked(), false);
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 2);
    assert.equal(ctx.runtime.starts[1]?.session.prNumber, 143);
  } finally {
    ctx.close();
  }
});

void test("restart menutup akses tidak terverifikasi dan rekonsiliasi membersihkan sesi sebelum slot dibuka", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    advance(ctx.clock, 1000);
    subscribePr(ctx.queue, 143, SHA_B, ctx.clock);
    validatePr(ctx.queue, 143, SHA_B, ctx.clock);
    const active = ctx.queue.getActiveSession();
    assert.ok(active);
    assert.equal(ctx.queue.listRoutes().filter((route) => route.state === "active").length, 2);
    ctx.runtime.inspectResult = {
      empty: false,
      residualResources: ["vm:preview-142"],
      liveProcesses: [],
      errors: [],
    };
    const blockedReconcile = await ctx.scheduler.retryBlockedCleanup();
    assert.equal(blockedReconcile.ok, false);
    const reconciled = await ctx.scheduler.reconcileAfterRestart();
    assert.equal(reconciled.ok, true);
    assert.equal(ctx.queue.listRoutes().filter((route) => route.state === "active").length, 0);
    assert.equal(ctx.queue.getSession(active.id)?.status, "cleaned");
    assert.equal(existsSync(runLockFile(ctx.root)), false);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 2);
    assert.equal(ctx.runtime.activeStack?.sha, SHA_B);
  } finally {
    ctx.close();
  }
});

void test("kunci host kedaluwarsa saja tidak membuat slot dianggap kosong", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    const active = ctx.queue.getActiveSession();
    assert.ok(active);
    advance(ctx.clock, 31 * 60 * 1000);
    const result = await ctx.scheduler.tick();
    assert.equal(result.blocked, true);
    assert.equal(ctx.queue.isSlotBlocked(), true);
    assert.equal(
      ctx.queue.listRoutes().every((route) => route.state === "revoked"),
      true,
    );
    assert.equal(ctx.runtime.stops.length, 0);
    const lock = readPreviewHostLock(ctx.root);
    assert.ok(previewLockMatchesSession(lock, active));
  } finally {
    ctx.close();
  }
});

void test("pembatalan saat build menghentikan provisioning dan membebaskan slot", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    ctx.runtime.pendingStart = true;
    const tickPromise = ctx.scheduler.tick();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 150);
    });
    assert.equal(ctx.queue.getActiveSession()?.status, "provisioning");
    ctx.queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: ctx.clock.value,
    });
    await tickPromise;
    assert.equal(ctx.queue.getActiveSession(), null);
    assert.equal(ctx.runtime.stops.length, 1);
    assert.equal(ctx.runtime.stops[0]?.session.stopReason, "stop");
  } finally {
    ctx.close();
  }
});

void test("reservasi nightly membatalkan build preview yang sedang berjalan", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    ctx.runtime.pendingStart = true;
    const tickPromise = ctx.scheduler.tick();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 150);
    });
    ctx.queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 704,
      runAttempt: 1,
      candidateSha: SHA_B,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    await tickPromise;
    assert.equal(ctx.runtime.stops.length, 1);
    assert.equal(ctx.runtime.stops[0]?.session.stopReason, "nightly_preempt");
    assert.equal(ctx.queue.getActiveSession(), null);
    ctx.runtime.pendingStart = false;
    await ctx.scheduler.tick();
    assert.equal(ctx.queue.getActiveSession()?.kind, "nightly");
  } finally {
    ctx.close();
  }
});

void test("nightly yang dibatalkan sebelum mengambil slot tidak mengganggu preview aktif", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    const reservation = ctx.queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 702,
      runAttempt: 1,
      candidateSha: SHA_B,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    ctx.queue.cancelNightlyReservation({
      repositoryId: REPO_ID,
      runId: 702,
      runAttempt: 1,
      now: ctx.clock.value,
    });
    assert.equal(ctx.queue.getNightlyReservation(REPO_ID, 702, 1)?.status, "cancelled");
    assert.equal(reservation.created, true);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.stops.length, 0);
    assert.equal(ctx.runtime.activeStack?.sha, SHA_A);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.active, true);
  } finally {
    ctx.close();
  }
});

void test("fork perlu persetujuan per SHA dan otorisasi aktor diperiksa ulang sebelum mengambil slot", async () => {
  let allowManage = true;
  const ctx = setup({
    authorize: (request) => Promise.resolve(request.requirement === "maintain" || allowManage),
  });
  try {
    subscribePr(ctx.queue, 300, SHA_A, ctx.clock, { isFork: true });
    validatePr(ctx.queue, 300, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 0);
    ctx.queue.approveFork({
      repositoryId: REPO_ID,
      prNumber: 300,
      headSha: SHA_A,
      approverId: 5,
      approverLogin: "maintainer",
      isMaintainer: true,
      now: ctx.clock.value,
    });
    allowManage = false;
    const denied = await ctx.scheduler.tick();
    assert.equal(denied.permissionDenied, true);
    assert.equal(ctx.runtime.starts.length, 0);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 300)?.active, false);
    const outbox = ctx.queue.listPendingOutbox().map((entry) => entry.dedupeKey);
    assert.ok(outbox.some((key) => key.startsWith("label:remove:")));
  } finally {
    ctx.close();
  }
});

void test("kegagalan setelah alokasi selalu melewati cleanup dan kegagalan build tidak membuat stack kedua", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    ctx.runtime.startMode = "unhealthy";
    const result = await ctx.scheduler.tick();
    assert.ok(result.failure);
    assert.equal(ctx.runtime.stops.length, 1);
    assert.equal(ctx.queue.isSlotBlocked(), false);
    assert.equal(ctx.queue.getActiveSession(), null);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.active, false);
    assert.equal(existsSync(runLockFile(ctx.root)), false);
    assert.equal(ctx.queue.listRoutes().length, 0);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.length, 1);
  } finally {
    ctx.close();
  }
});

void test("restart dan tick nightly tidak memakai adapter preview walau lock kedaluwarsa atau hilang", async () => {
  const ctx = setup();
  try {
    ctx.queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 705,
      runAttempt: 1,
      candidateSha: SHA_C,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    const started = await ctx.scheduler.tick();
    assert.equal(started.started?.kind, "nightly");
    ctx.queue.activateNightlyProvision({
      repositoryId: REPO_ID,
      runId: 705,
      runAttempt: 1,
      candidateSha: SHA_C,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    advance(ctx.clock, 31 * 60 * 1000);
    const tick = await ctx.scheduler.tick();
    assert.equal(tick.blocked, false);
    assert.equal(tick.active?.kind, "nightly");
    assert.equal(ctx.runtime.stops.length, 0);
    assert.equal(ctx.runtime.starts.length, 0);
    const reconciled = await ctx.scheduler.reconcileAfterRestart();
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.blocked, false);
    assert.equal(reconciled.session?.kind, "nightly");
    assert.equal(ctx.runtime.stops.length, 0);
    rmSync(runLockFile(ctx.root), { force: true });
    const missingLockTick = await ctx.scheduler.tick();
    assert.equal(missingLockTick.blocked, false);
    assert.equal(missingLockTick.active?.kind, "nightly");
    assert.equal(ctx.runtime.starts.length, 0);
    ctx.queue.recordNightlyCleanupResult({
      repositoryId: REPO_ID,
      runId: 705,
      runAttempt: 1,
      ok: false,
      residue: ["simulasi cleanup gagal"],
      now: ctx.clock.value,
    });
    const retry = await ctx.scheduler.retryBlockedCleanup();
    assert.equal(retry.ok, false);
    assert.equal(retry.session?.kind, "nightly");
    assert.equal(ctx.runtime.stops.length, 0);
  } finally {
    ctx.close();
  }
});

void test("pemulihan setelah nightly memakai batas waktu semula dan antrean biasa didahulukan", async () => {
  const ctx = setup();
  try {
    subscribePr(ctx.queue, 142, SHA_A, ctx.clock);
    validatePr(ctx.queue, 142, SHA_A, ctx.clock);
    await ctx.scheduler.tick();
    const originalExpiry = ctx.queue.getSubscription(REPO_ID, 142)?.expiresAt;
    advance(ctx.clock, 1000);
    ctx.queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 703,
      runAttempt: 1,
      candidateSha: SHA_B,
      expectedMainSha: SHA_A,
      now: ctx.clock.value,
    });
    await ctx.scheduler.tick();
    const preempted = ctx.queue.getSubscription(REPO_ID, 142);
    assert.ok(preempted);
    assert.equal(preempted.restoreEligible, true);
    assert.equal(preempted.expiresAt, originalExpiry);
    await ctx.scheduler.tick();
    const nightly = ctx.queue.getActiveSession();
    assert.ok(nightly);
    assert.equal(nightly.kind, "nightly");
    advance(ctx.clock, 1000);
    subscribePr(ctx.queue, 143, SHA_C, ctx.clock);
    validatePr(ctx.queue, 143, SHA_C, ctx.clock);
    ctx.queue.finalizeNightlyCleanup({
      repositoryId: REPO_ID,
      runId: 703,
      runAttempt: 1,
      ok: true,
      now: ctx.clock.value,
    });
    releasePreviewSessionLock(ctx.root, nightly);
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.at(-1)?.session.prNumber, 143);
    advance(ctx.clock, 1000);
    ctx.queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 143,
      reason: "stop",
      now: ctx.clock.value,
    });
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
    assert.equal(ctx.runtime.starts.at(-1)?.session.prNumber, 142);
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.requestSource, "restore");
    assert.equal(ctx.queue.getSubscription(REPO_ID, 142)?.expiresAt, originalExpiry);
  } finally {
    ctx.close();
  }
});
