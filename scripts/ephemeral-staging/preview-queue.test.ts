import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadPreviewContract,
  previewEnvironmentName,
  previewPlatformHostname,
  previewPpidHostname,
  validatePreviewContract,
} from "./preview-contract.ts";
import { isRecord } from "./util.ts";
import {
  PreviewQueueStore,
  previewQueueDatabaseFile,
  summarizeQueueState,
} from "./preview-queue.ts";

const CONTRACT_FILE = fileURLToPath(
  new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
);
const CONTRACT = loadPreviewContract(CONTRACT_FILE);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const BASE = "d".repeat(40);

function withQueue<T>(callback: (queue: PreviewQueueStore, root: string) => T): T {
  const root = mkdtempSync(path.join(tmpdir(), "preview-queue-"));
  const queue = new PreviewQueueStore({ stateRoot: root });
  try {
    return callback(queue, root);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function subscribe(
  queue: PreviewQueueStore,
  prNumber: number,
  options: {
    headSha?: string;
    isFork?: boolean;
    now?: Date;
    source?: "label" | "command";
  } = {},
): void {
  queue.subscribePreview({
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber,
    headSha: options.headSha ?? SHA_A,
    baseSha: BASE,
    targetBranch: "staging",
    headRepositoryId: options.isFork ? 999 : REPO_ID,
    headRepository: options.isFork ? "fork/gemastik" : REPO,
    isFork: options.isFork ?? false,
    actorId: 10,
    actorLogin: "reviewer",
    source: options.source ?? "label",
    now: options.now ?? new Date("2026-01-01T00:00:00Z"),
  });
}

function passValidation(queue: PreviewQueueStore, prNumber: number, sha: string, now: Date): void {
  for (const check of CONTRACT.requiredChecks) {
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber,
      headSha: sha,
      checkName: check.name,
      passed: true,
      runUrl: `https://github.com/${REPO}/actions/runs/${check.name === "pr-validation" ? "1" : "2"}`,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now,
    });
  }
}

void test("kontrak preview memuat batas sesi, hostname, dan profil isolasi yang ketat", () => {
  assert.equal(CONTRACT.repository, REPO);
  assert.equal(CONTRACT.sessionTtlMs, 2 * 60 * 60 * 1000);
  assert.equal(CONTRACT.maxSessionTtlMs, 6 * 60 * 60 * 1000);
  assert.equal(CONTRACT.idleTimeoutMs, 30 * 60 * 1000);
  assert.equal(previewPlatformHostname(CONTRACT, 142), "pr-142.preview.localhost");
  assert.equal(previewPpidHostname(CONTRACT, 142), "ppid-pr-142.preview.localhost");
  assert.equal(previewEnvironmentName(CONTRACT, 142), "preview-pr-142");
  assert.equal(CONTRACT.vmProfile.allowHostDockerSocket, false);
  assert.equal(CONTRACT.vmProfile.allowWritableSharedCache, false);
  assert.equal(CONTRACT.isolatedRequirements.disableFixturesMocksTestRunners, true);
  assert.deepEqual(
    CONTRACT.requiredChecks.map((check) => [check.kind, check.name]),
    [["workflow_run", "pr-validation"]],
  );
  const parsed: unknown = JSON.parse(readFileSync(CONTRACT_FILE, "utf8"));
  assert.ok(isRecord(parsed));
  const raw = parsed;
  assert.throws(
    () => validatePreviewContract({ ...raw, maxSessionTtlMs: 1000 }),
    /Batas TTL preview/,
  );
  const proxy = raw["proxy"];
  assert.ok(isRecord(proxy));
  assert.throws(
    () =>
      validatePreviewContract({
        ...raw,
        proxy: { ...proxy, stripAccessTokenHeader: false },
      }),
    /stripAccessTokenHeader/,
  );
});

void test("langganan preview idempoten untuk label dan komentar serta tidak duplikat saat push", () => {
  withQueue((queue, root) => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    subscribe(queue, 142, { now: t0 });
    const repeated = queue.subscribePreview({
      repositoryId: REPO_ID,
      repository: REPO,
      prNumber: 142,
      headSha: SHA_A,
      baseSha: BASE,
      targetBranch: "staging",
      headRepositoryId: REPO_ID,
      headRepository: REPO,
      isFork: false,
      actorId: 10,
      actorLogin: "reviewer",
      source: "command",
      now: new Date(t0.getTime() + 60_000),
    });
    assert.equal(repeated.created, false);
    assert.equal(repeated.candidateChanged, false);
    assert.equal(queue.listSubscriptions().length, 1);
    assert.equal(repeated.subscription.requestedAt, t0.toISOString());
    const pushed = queue.recordPush({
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
      now: new Date(t0.getTime() + 120_000),
    });
    assert.ok(pushed);
    assert.equal(queue.listSubscriptions().length, 1);
    assert.equal(pushed.headSha, SHA_B);
    assert.equal(pushed.candidateState, "waiting_ci");
    const reopened = new PreviewQueueStore({ stateRoot: root });
    try {
      assert.ok(previewQueueDatabaseFile(root).endsWith(path.join("preview", "queue.sqlite3")));
      assert.equal(reopened.getSubscription(REPO_ID, 142)?.headSha, SHA_B);
      assert.equal(
        reopened.listPendingOutbox().filter((entry) => entry.kind === "comment_update").length,
        1,
      );
    } finally {
      reopened.close();
    }
  });
});

void test("agregasi multi-check sintetis tetap menunggu semua check untuk SHA yang sama", () => {
  withQueue((queue) => {
    subscribe(queue, 142);
    const requiredChecks = ["pr-validation", "check-tambahan"];
    const now = new Date("2026-01-01T00:01:00Z");
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_A,
      checkName: "pr-validation",
      passed: true,
      requiredChecks,
      now,
    });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_A,
      checkName: "check-tambahan",
      passed: true,
      requiredChecks,
      now: new Date(now.getTime() + 1000),
    });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_passed");
    assert.equal(
      queue.getSubscription(REPO_ID, 142)?.candidateReadyAt,
      new Date(now.getTime() + 1000).toISOString(),
    );
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_B,
      checkName: "pr-validation",
      passed: true,
      requiredChecks,
      now,
    });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.headSha, SHA_A);
  });
});

void test("persetujuan fork terikat SHA dan dicabut saat push baru", () => {
  withQueue((queue) => {
    subscribe(queue, 200, { isFork: true });
    const now = new Date("2026-01-01T00:01:00Z");
    passValidation(queue, 200, SHA_A, now);
    assert.equal(queue.hasForkApproval(REPO_ID, 200, SHA_A), false);
    queue.approveFork({
      repositoryId: REPO_ID,
      prNumber: 200,
      headSha: SHA_A,
      approverId: 7,
      approverLogin: "maintainer",
      isMaintainer: true,
      now,
    });
    assert.equal(queue.hasForkApproval(REPO_ID, 200, SHA_A), true);
    assert.throws(
      () =>
        queue.approveFork({
          repositoryId: REPO_ID,
          prNumber: 200,
          headSha: SHA_A,
          approverId: 8,
          approverLogin: "writer",
          isMaintainer: false,
          now,
        }),
      /maintainer/,
    );
    queue.recordPush({
      repositoryId: REPO_ID,
      prNumber: 200,
      headSha: SHA_C,
      baseSha: BASE,
      headRepositoryId: 999,
      headRepository: "fork/gemastik",
      isFork: true,
      targetBranch: "staging",
      actorId: 10,
      actorLogin: "reviewer",
      now,
    });
    assert.equal(queue.hasForkApproval(REPO_ID, 200, SHA_A), false);
    assert.equal(queue.hasForkApproval(REPO_ID, 200, SHA_C), false);
  });
});

void test("extend menambah satu jam hingga maksimum enam jam dan stop melepas label", () => {
  withQueue((queue) => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    subscribe(queue, 142, { now: t0 });
    passValidation(queue, 142, SHA_A, t0);
    const session = queue.reserveSession({
      kind: "preview",
      repositoryId: REPO_ID,
      repository: REPO,
      prNumber: 142,
      candidateSha: SHA_A,
      baseSha: BASE,
      actorId: 10,
      actorLogin: "reviewer",
      owner: "preview:142",
      hostLockOwner: "preview:142",
      hostLockRunKey: "preview-142",
      now: t0,
    });
    queue.markSessionReady({
      sessionId: session.id,
      generation: session.generation,
      platformHostname: previewPlatformHostname(CONTRACT, 142),
      ppidHostname: previewPpidHostname(CONTRACT, 142),
      environment: previewEnvironmentName(CONTRACT, 142),
      sessionTtlMs: CONTRACT.sessionTtlMs,
      maxSessionTtlMs: CONTRACT.maxSessionTtlMs,
      now: t0,
    });
    const extended = queue.extendPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      actorId: 10,
      actorLogin: "reviewer",
      extendMs: CONTRACT.extendTtlMs,
      now: new Date(t0.getTime() + 60_000),
    });
    assert.equal(extended.expiresAt, new Date(t0.getTime() + 3 * 60 * 60 * 1000).toISOString());
    let last = extended.expiresAt;
    for (let count = 0; count < 6; count += 1) {
      last = queue.extendPreview({
        repositoryId: REPO_ID,
        prNumber: 142,
        actorId: 10,
        actorLogin: "reviewer",
        extendMs: CONTRACT.extendTtlMs,
        now: new Date(t0.getTime() + 60_000),
      }).expiresAt;
    }
    assert.equal(last, new Date(t0.getTime() + 6 * 60 * 60 * 1000).toISOString());
    queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      actorId: 10,
      actorLogin: "reviewer",
      now: new Date(t0.getTime() + 120_000),
    });
    const stopped = queue.getSubscription(REPO_ID, 142);
    assert.equal(stopped?.active, false);
    const outboxKeys = queue.listPendingOutbox().map((entry) => entry.dedupeKey);
    assert.ok(outboxKeys.some((key) => key.startsWith("label:remove:")));
    const state = summarizeQueueState(queue);
    assert.equal(state["slotBlocked"], false);
  });
});

void test("slot tunggal menolak reservasi kedua dan antrean nightly mengalahkan preview", () => {
  withQueue((queue) => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    subscribe(queue, 142, { now: t0 });
    passValidation(queue, 142, SHA_A, t0);
    const first = queue.reserveSession({
      kind: "preview",
      repositoryId: REPO_ID,
      repository: REPO,
      prNumber: 142,
      candidateSha: SHA_A,
      baseSha: BASE,
      actorId: 10,
      actorLogin: "reviewer",
      owner: "preview:142",
      hostLockOwner: "preview:142",
      hostLockRunKey: "preview-142",
      now: t0,
    });
    assert.throws(
      () =>
        queue.reserveSession({
          kind: "nightly",
          repositoryId: REPO_ID,
          repository: REPO,
          candidateSha: SHA_B,
          owner: "nightly:1-1",
          hostLockOwner: "broker:1-1",
          hostLockRunKey: "1-1",
          now: t0,
        }),
      /sedang dipakai/,
    );
    queue.beginSessionStop({
      sessionId: first.id,
      generation: first.generation,
      reason: "stop",
      now: t0,
    });
    queue.completeSessionCleanup({
      sessionId: first.id,
      generation: first.generation,
      ok: true,
      now: t0,
    });
    const reservation = queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 500,
      runAttempt: 1,
      candidateSha: SHA_B,
      expectedMainSha: SHA_A,
      now: t0,
    });
    const candidate = queue.dequeueReservationCandidate();
    assert.ok(candidate);
    assert.equal(candidate.session.kind, "nightly");
    assert.equal(candidate.session.reservationId, reservation.reservation.id);
    assert.equal(queue.getNightlyReservation(REPO_ID, 500, 1)?.status, "granted");
    assert.ok(candidate.session.hostLockOwner.startsWith("broker:"));
  });
});
