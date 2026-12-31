import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import type { RepositoryPermission } from "./preview-contract.ts";
import type { GitHubCommitStatus, GitHubPullRequest, RepositoryAccess } from "./preview-github.ts";
import { pollPreviewGitHub } from "./preview-poller.ts";
import type {
  PreviewPollerGitHubApi,
  PreviewPollComment,
  PreviewPollIssueEvent,
} from "./preview-poller.ts";
import { PreviewQueueStore } from "./preview-queue.ts";

const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const OWNER_ID = CONTRACT.ownerActorIds[0] ?? 0;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const BASE = "d".repeat(40);

class FakePollerApi implements PreviewPollerGitHubApi {
  comments: PreviewPollComment[] = [];
  events: PreviewPollIssueEvent[] = [];
  runs: Record<string, unknown>[] = [];
  permission: RepositoryPermission = "write";
  pullRequest: GitHubPullRequest = {
    number: 142,
    state: "open",
    merged: false,
    baseRef: "staging",
    baseSha: BASE,
    headSha: SHA_A,
    headRepositoryId: REPO_ID,
    headRepository: REPO,
    htmlUrl: "https://github.com/gemastik2026/gemastik/pull/142",
  };
  statuses: GitHubCommitStatus[] = [];
  outboxActions: string[] = [];
  getRepositoryPermission(): Promise<RepositoryAccess> {
    return Promise.resolve({ role: this.permission, userId: OWNER_ID });
  }
  listCommitStatuses(
    _repository: string,
    _sha: string,
    page: number,
  ): Promise<GitHubCommitStatus[]> {
    return Promise.resolve(page === 1 ? this.statuses : []);
  }
  getPullRequest(): Promise<GitHubPullRequest> {
    return Promise.resolve(this.pullRequest);
  }
  listIssueComments(
    _repository: string,
    _since: string | null,
    page: number,
  ): Promise<PreviewPollComment[]> {
    return Promise.resolve(page === 1 ? this.comments : []);
  }
  listIssueEvents(_repository: string, page: number): Promise<PreviewPollIssueEvent[]> {
    return Promise.resolve(page === 1 ? this.events : []);
  }
  listValidationRuns(): Promise<Record<string, unknown>[]> {
    return Promise.resolve(this.runs);
  }
  createComment(): Promise<{ id: number }> {
    this.outboxActions.push("comment_create");
    return Promise.resolve({ id: 900 });
  }
  updateComment(): Promise<void> {
    this.outboxActions.push("comment_update");
    return Promise.resolve();
  }
  addLabel(): Promise<void> {
    this.outboxActions.push("label_add");
    return Promise.resolve();
  }
  removeLabel(): Promise<void> {
    this.outboxActions.push("label_remove");
    return Promise.resolve();
  }
  createDeployment(): Promise<{ id: number }> {
    this.outboxActions.push("deployment_create");
    return Promise.resolve({ id: 901 });
  }
  createDeploymentStatus(): Promise<void> {
    this.outboxActions.push("deployment_status");
    return Promise.resolve();
  }
}

function comment(
  id: number,
  body: string,
  createdAt: string,
  overrides: Partial<PreviewPollComment> = {},
): PreviewPollComment {
  return {
    id,
    prNumber: 142,
    body,
    createdAt,
    updatedAt: createdAt,
    actor: { id: OWNER_ID, login: "owner", type: "User" },
    ...overrides,
  };
}

function labelEvent(
  id: number,
  event: string,
  createdAt: string,
  overrides: Partial<PreviewPollIssueEvent> = {},
): PreviewPollIssueEvent {
  return {
    id,
    event,
    prNumber: 142,
    label: "preview",
    createdAt,
    actor: { id: OWNER_ID, login: "owner", type: "User" },
    ...overrides,
  };
}

function makeReady(queue: PreviewQueueStore, clock: { value: Date }): void {
  const session = queue.reserveSession({
    kind: "preview",
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    candidateSha: SHA_A,
    baseSha: BASE,
    owner: "preview:142",
    hostLockOwner: "preview:142",
    hostLockRunKey: "preview-142",
    now: clock.value,
  });
  queue.markSessionReady({
    sessionId: session.id,
    generation: session.generation,
    platformHostname: "pr-142.preview.localhost",
    ppidHostname: "ppid-pr-142.preview.localhost",
    environment: "preview-pr-142",
    sessionTtlMs: CONTRACT.sessionTtlMs,
    maxSessionTtlMs: CONTRACT.maxSessionTtlMs,
    now: clock.value,
  });
}

void test("poller mengabaikan komentar sebelum aktivasi, bot, edit, non-owner, dan memproses perintah owner sekali", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-poller-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakePollerApi();
  try {
    const first = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(first.errors.length, 0);
    const activation = queue.getPollActivation(REPO_ID);
    assert.ok(activation);
    clock.value = new Date("2026-01-01T00:01:00Z");
    api.comments = [
      comment(1, "/preview", "2025-12-31T23:59:00Z"),
      comment(2, "/preview", "2026-01-01T00:01:10Z", {
        updatedAt: "2026-01-01T00:02:00Z",
      }),
      comment(3, "/preview", "2026-01-01T00:01:20Z", {
        actor: { id: 99, login: "preview[bot]", type: "Bot" },
      }),
      comment(4, "/preview", "2026-01-01T00:01:30Z", {
        actor: { id: 10, login: "other", type: "User" },
      }),
    ];
    const ignored = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(ignored.commentsProcessed, 0);
    assert.equal(queue.getSubscription(REPO_ID, 142), null);
    api.comments = [comment(5, "/preview", "2026-01-01T00:01:40Z")];
    const processed = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(processed.commentsProcessed, 1);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    const again = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(again.commentsProcessed, 0);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.generation, 1);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("restart poller tanpa replay mempertahankan TTL, langganan, takeover, label, dan outbox", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-poller-restart-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  let queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakePollerApi();
  try {
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    clock.value = new Date("2026-01-01T00:01:00Z");
    api.comments = [comment(10, "/preview", "2026-01-01T00:01:10Z")];
    api.events = [labelEvent(20, "labeled", "2026-01-01T00:01:05Z")];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    makeReady(queue, clock);
    const beforeExtend = queue.getSubscription(REPO_ID, 142)?.expiresAt;
    api.comments = [
      comment(10, "/preview", "2026-01-01T00:01:10Z"),
      comment(11, "/preview extend", "2026-01-01T00:02:10Z"),
    ];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    const extended = queue.getSubscription(REPO_ID, 142)?.expiresAt;
    assert.notEqual(extended, beforeExtend);
    const outboxCount = queue.listPendingOutbox(100).length;
    queue.close();
    queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
    clock.value = new Date("2026-01-01T00:03:00Z");
    const replay = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(replay.commentsProcessed, 0);
    assert.equal(replay.labelsProcessed, 0);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.expiresAt, extended);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.generation, 1);
    assert.equal(queue.listPendingOutbox(100).length <= outboxCount, true);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("stop mencatat penanda sehingga event label lama tidak menghidupkan ulang permintaan", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-poller-stop-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakePollerApi();
  try {
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    clock.value = new Date("2026-01-01T00:01:00Z");
    api.comments = [comment(30, "/preview", "2026-01-01T00:01:10Z")];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: clock.value,
    });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, false);
    clock.value = new Date("2026-01-01T00:02:00Z");
    api.comments = [];
    api.events = [labelEvent(31, "labeled", "2026-01-01T00:00:30Z")];
    const result = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(result.errors.length, 0);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, false);
    assert.equal(queue.getActiveSession(), null);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("validasi CI dari workflow diverifikasi sebelum kandidat siap dan SHA lama diabaikan", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-poller-ci-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakePollerApi();
  try {
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    clock.value = new Date("2026-01-01T00:01:00Z");
    api.comments = [comment(40, "/preview", "2026-01-01T00:01:10Z")];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    api.runs = [
      {
        action: "completed",
        repository: { id: REPO_ID, full_name: REPO },
        app: { id: 15368, slug: "github-actions" },
        workflow_run: {
          id: 123,
          name: "Validasi PR #142",
          display_title: "Validasi PR #142",
          path: ".github/workflows/pr.yml",
          event: "pull_request",
          conclusion: "success",
          head_sha: SHA_B,
          html_url: "https://github.com/gemastik2026/gemastik/actions/runs/123",
          repository: { id: REPO_ID, full_name: REPO },
          head_repository: { id: REPO_ID, full_name: REPO },
          pull_requests: [
            {
              number: 142,
              head: { sha: SHA_B },
              base: { sha: BASE, ref: "staging" },
            },
          ],
        },
      },
    ];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
    api.runs = [
      {
        action: "completed",
        repository: { id: REPO_ID, full_name: REPO },
        app: { id: 15368, slug: "github-actions" },
        workflow_run: {
          id: 124,
          name: "Validasi PR #142",
          display_title: "Validasi PR #142",
          path: ".github/workflows/pr.yml",
          event: "pull_request",
          conclusion: "success",
          head_sha: SHA_A,
          html_url: "https://github.com/gemastik2026/gemastik/actions/runs/124",
          repository: { id: REPO_ID, full_name: REPO },
          head_repository: { id: REPO_ID, full_name: REPO },
          pull_requests: [
            {
              number: 142,
              head: { sha: SHA_A },
              base: { sha: BASE, ref: "staging" },
            },
          ],
        },
      },
    ];
    const validated = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(validated.validationsRecorded >= 1, true);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("trusted-quality-policy diverifikasi sebagai commit status dan base berubah membatalkan bukti lama", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-poller-status-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakePollerApi();
  const workflowRun = {
    id: 124,
    name: "Validasi PR #142",
    display_title: "Validasi PR #142",
    path: ".github/workflows/pr.yml",
    event: "pull_request",
    conclusion: "success",
    head_sha: SHA_A,
    html_url: "https://github.com/gemastik2026/gemastik/actions/runs/124",
    repository: { id: REPO_ID, full_name: REPO },
    head_repository: { id: REPO_ID, full_name: REPO },
    pull_requests: [{ number: 142, head: { sha: SHA_A }, base: { sha: BASE, ref: "staging" } }],
  };
  const status = (overrides: Partial<GitHubCommitStatus> = {}): GitHubCommitStatus => ({
    context: "trusted-quality-policy",
    state: "success",
    sha: SHA_A,
    creatorId: 41898282,
    creatorLogin: "github-actions[bot]",
    targetUrl: `https://github.com/${REPO}/actions/runs/900?pr=142&head=${SHA_A}&base=${BASE}&attempt=1`,
    description: "lolos",
    updatedAt: "2026-01-01T00:01:30Z",
    ...overrides,
  });
  try {
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    clock.value = new Date("2026-01-01T00:01:00Z");
    api.comments = [comment(50, "/preview", "2026-01-01T00:01:10Z")];
    api.runs = [
      {
        action: "completed",
        repository: { id: REPO_ID, full_name: REPO },
        app: { id: 15368, slug: "github-actions" },
        workflow_run: workflowRun,
      },
    ];
    api.statuses = [status({ state: "pending" })];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
    api.statuses = [status()];
    const passed = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(passed.validationsRecorded >= 2, true);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_passed");
    clock.value = new Date("2026-01-01T00:02:00Z");
    api.pullRequest = { ...api.pullRequest, baseSha: SHA_B };
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.baseSha, SHA_B);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
    api.statuses = [
      status({
        targetUrl: `https://github.com/${REPO}/actions/runs/900?pr=142&head=${SHA_A}&base=${BASE}&attempt=1`,
      }),
    ];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("poller memilih run validasi terbaru dan run cancelled lama tidak menimpa sukses", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-poller-runs-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakePollerApi();
  const makeRun = (
    id: number,
    runNumber: number,
    conclusion: string | null,
    status = "completed",
  ): Record<string, unknown> => ({
    action: status === "completed" ? "completed" : "in_progress",
    repository: { id: REPO_ID, full_name: REPO },
    app: { id: 15368, slug: "github-actions" },
    workflow_run: {
      id,
      run_number: runNumber,
      run_attempt: 1,
      name: "Validasi PR #142",
      display_title: "Validasi PR #142",
      path: ".github/workflows/pr.yml",
      event: "pull_request",
      status,
      conclusion,
      head_sha: SHA_A,
      html_url: `https://github.com/${REPO}/actions/runs/${String(id)}`,
      repository: { id: REPO_ID, full_name: REPO },
      head_repository: { id: REPO_ID, full_name: REPO },
      pull_requests: [{ number: 142, head: { sha: SHA_A }, base: { sha: BASE, ref: "staging" } }],
    },
  });
  const successRun = makeRun(52830800373, 163, "success");
  const cancelledOld = makeRun(52830799369, 161, "cancelled");
  const cancelledOlder = makeRun(52830799068, 160, "cancelled");
  const status: GitHubCommitStatus = {
    context: "trusted-quality-policy",
    state: "success",
    sha: SHA_A,
    creatorId: 41898282,
    creatorLogin: "github-actions[bot]",
    targetUrl: `https://github.com/${REPO}/actions/runs/900?pr=142&head=${SHA_A}&base=${BASE}&attempt=1`,
    description: "lolos",
    updatedAt: "2026-01-01T00:01:30Z",
  };
  try {
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    clock.value = new Date("2026-01-01T00:01:00Z");
    api.comments = [comment(60, "/preview", "2026-01-01T00:01:10Z")];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    for (const runs of [
      [successRun, cancelledOld, cancelledOlder],
      [cancelledOld, successRun, cancelledOlder],
      [cancelledOld, cancelledOlder, successRun],
    ]) {
      api.runs = runs;
      api.statuses = [status];
      const result = await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
      assert.equal(result.validationsRecorded >= 2, true);
      const subscription = queue.getSubscription(REPO_ID, 142);
      assert.equal(subscription?.candidateState, "ci_passed");
      assert.equal(subscription.failureReason, null);
    }
    const events = JSON.stringify(queue.listEvents(50));
    assert.match(events, /52830800373/);
    assert.doesNotMatch(events, /52830799369/);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("poller menahan kelulusan untuk run terbaru yang gagal, cancelled, atau masih berjalan", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-poller-latest-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakePollerApi();
  const makeRun = (
    id: number,
    runNumber: number,
    conclusion: string | null,
    status = "completed",
  ): Record<string, unknown> => ({
    action: status === "completed" ? "completed" : "in_progress",
    repository: { id: REPO_ID, full_name: REPO },
    app: { id: 15368, slug: "github-actions" },
    workflow_run: {
      id,
      run_number: runNumber,
      run_attempt: 1,
      name: "Validasi PR #142",
      display_title: "Validasi PR #142",
      path: ".github/workflows/pr.yml",
      event: "pull_request",
      status,
      conclusion,
      head_sha: SHA_A,
      html_url: `https://github.com/${REPO}/actions/runs/${String(id)}`,
      repository: { id: REPO_ID, full_name: REPO },
      head_repository: { id: REPO_ID, full_name: REPO },
      pull_requests: [{ number: 142, head: { sha: SHA_A }, base: { sha: BASE, ref: "staging" } }],
    },
  });
  try {
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    clock.value = new Date("2026-01-01T00:01:00Z");
    api.comments = [comment(70, "/preview", "2026-01-01T00:01:10Z")];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    api.runs = [makeRun(600, 200, "success"), makeRun(601, 201, "failure")];
    await pollPreviewGitHub({ contract: CONTRACT, queue, api, now: clock.value });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_failed");
    assert.match(queue.getSubscription(REPO_ID, 142)?.failureReason ?? "", /failure/);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
  const root2 = mkdtempSync(path.join(tmpdir(), "preview-poller-running-"));
  const clock2 = { value: new Date("2026-01-01T00:00:00Z") };
  const queue2 = new PreviewQueueStore({ stateRoot: root2, now: () => clock2.value });
  const api2 = new FakePollerApi();
  try {
    await pollPreviewGitHub({ contract: CONTRACT, queue: queue2, api: api2, now: clock2.value });
    clock2.value = new Date("2026-01-01T00:01:00Z");
    api2.comments = [comment(71, "/preview", "2026-01-01T00:01:10Z")];
    await pollPreviewGitHub({ contract: CONTRACT, queue: queue2, api: api2, now: clock2.value });
    api2.runs = [makeRun(600, 200, "success"), makeRun(602, 202, null, "in_progress")];
    const result = await pollPreviewGitHub({
      contract: CONTRACT,
      queue: queue2,
      api: api2,
      now: clock2.value,
    });
    assert.equal(result.validationsRecorded, 0);
    assert.equal(queue2.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
  } finally {
    queue2.close();
    rmSync(root2, { recursive: true, force: true });
  }
});
