import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import type { RepositoryPermission } from "./preview-contract.ts";
import {
  authorizePreviewCommand,
  commandPermissionRequirement,
  createFetchPreviewGitHubApi,
  flushPreviewOutbox,
  handlePreviewWebhook,
  parsePreviewCommand,
  renderPreviewComment,
  verifyCommitStatusValidation,
  verifyWebhookSignature,
  verifyWorkflowRunValidation,
} from "./preview-github.ts";
import type { GitHubCommitStatus, RepositoryAccess } from "./preview-github.ts";
import { runPreviewSupervisor, validatePreviewSupervisorConfig } from "./preview-supervisor.ts";
import type { GitHubPullRequest, PreviewGitHubApi, PreviewWebhookDeps } from "./preview-github.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { isRecord } from "./util.ts";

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
const SECRET = randomBytes(32).toString("hex");

class FakeGitHubApi implements PreviewGitHubApi {
  permissions = new Map<string, RepositoryPermission>();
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
  comments = new Map<number, string>();
  nextCommentId = 500;
  labels = new Set<number>();
  deployments: Array<Record<string, unknown>> = [];
  deploymentStatuses: Array<Record<string, unknown>> = [];
  nextDeploymentId = 900;
  calls: string[] = [];
  failComment = false;
  failLabel = false;

  getRepositoryPermission(_repository: string, login: string): Promise<RepositoryAccess> {
    this.calls.push(`permission:${login}`);
    return Promise.resolve({
      role: this.permissions.get(login) ?? "none",
      userId: login === "outsider" ? 999 : 141229114,
    });
  }

  getPullRequest(): Promise<GitHubPullRequest> {
    this.calls.push("getPullRequest");
    return Promise.resolve(this.pullRequest);
  }

  createComment(_repository: string, prNumber: number, body: string): Promise<{ id: number }> {
    if (this.failComment) return Promise.reject(new Error("GitHub gagal"));
    const id = this.nextCommentId;
    this.nextCommentId += 1;
    this.comments.set(id, body);
    this.calls.push(`createComment:${String(prNumber)}`);
    return Promise.resolve({ id });
  }

  updateComment(_repository: string, commentId: number, body: string): Promise<void> {
    if (this.failComment) return Promise.reject(new Error("GitHub gagal"));
    this.comments.set(commentId, body);
    this.calls.push(`updateComment:${String(commentId)}`);
    return Promise.resolve();
  }

  addLabel(_repository: string, prNumber: number, label: string): Promise<void> {
    if (this.failLabel) return Promise.reject(new Error("Label gagal"));
    this.labels.add(prNumber);
    this.calls.push(`addLabel:${label}`);
    return Promise.resolve();
  }

  removeLabel(_repository: string, prNumber: number, label: string): Promise<void> {
    if (this.failLabel) return Promise.reject(new Error("Label gagal"));
    this.labels.delete(prNumber);
    this.calls.push(`removeLabel:${label}`);
    return Promise.resolve();
  }

  createDeployment(input: {
    repository: string;
    ref: string;
    environment: string;
    description: string;
  }): Promise<{ id: number }> {
    const id = this.nextDeploymentId;
    this.nextDeploymentId += 1;
    this.deployments.push({ id, ...input });
    return Promise.resolve({ id });
  }

  createDeploymentStatus(input: {
    repository: string;
    deploymentId: number;
    state: string;
    description: string;
    environmentUrl?: string | undefined;
  }): Promise<void> {
    this.deploymentStatuses.push({ ...input });
    return Promise.resolve();
  }
}

function withContext<T>(
  callback: (context: {
    root: string;
    clock: { value: Date };
    queue: PreviewQueueStore;
    api: FakeGitHubApi;
    deps: PreviewWebhookDeps;
  }) => Promise<T> | T,
): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), "preview-github-"));
  const clock = { value: new Date("2026-01-01T00:00:00Z") };
  const queue = new PreviewQueueStore({ stateRoot: root, now: () => clock.value });
  const api = new FakeGitHubApi();
  const deps: PreviewWebhookDeps = {
    contract: CONTRACT,
    queue,
    api,
    secret: SECRET,
    now: () => clock.value,
  };
  return Promise.resolve()
    .then(() => callback({ root, clock, queue, api, deps }))
    .finally(() => {
      queue.close();
      rmSync(root, { recursive: true, force: true });
    });
}

function sign(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body, "utf8").digest("hex")}`;
}

async function sendWebhook(
  deps: PreviewWebhookDeps,
  event: string,
  deliveryId: string,
  payload: Record<string, unknown>,
  signature?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const rawBody = JSON.stringify(payload);
  return handlePreviewWebhook(
    {
      headers: {
        "x-github-event": event,
        "x-github-delivery": deliveryId,
        "x-hub-signature-256": signature ?? sign(rawBody),
      },
      rawBody,
    },
    deps,
  );
}

function commentPayload(
  body: string,
  options: {
    commentId?: number;
    senderLogin?: string;
    senderType?: string;
    updatedAt?: string;
  } = {},
): Record<string, unknown> {
  return {
    action: "created",
    repository: { id: REPO_ID, full_name: REPO },
    issue: { number: 142, pull_request: { url: "https://api.github.com/pulls/142" } },
    comment: {
      id: options.commentId ?? 77,
      body,
      updated_at: options.updatedAt ?? "2026-01-01T00:00:00Z",
    },
    sender: {
      id: options.senderLogin === "bot" ? 10 : 141229114,
      login: options.senderLogin ?? "reviewer",
      type: options.senderType ?? "User",
    },
  };
}

function prPayload(
  action: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    action,
    repository: { id: REPO_ID, full_name: REPO },
    sender: { id: 10, login: "reviewer", type: "User" },
    pull_request: {
      number: 142,
      state: "open",
      merged: false,
      base: { ref: "staging", sha: BASE },
      head: { sha: SHA_A, repo: { id: REPO_ID, full_name: REPO } },
      html_url: "https://github.com/gemastik2026/gemastik/pull/142",
      ...overrides,
    },
    ...(action === "labeled" || action === "unlabeled" ? { label: { name: "preview" } } : {}),
  };
}

function workflowPayload(
  options: {
    name?: string;
    displayTitle?: string;
    path?: string;
    event?: string;
    conclusion?: string;
    headSha?: string;
    prNumber?: number;
    baseSha?: string;
    publisherId?: number;
    publisherLogin?: string;
    repositoryId?: number;
  } = {},
): Record<string, unknown> {
  const headSha = options.headSha ?? SHA_A;
  const prNumber = options.prNumber ?? 142;
  const title = `Validasi PR #${String(prNumber)}`;
  return {
    action: "completed",
    repository: { id: options.repositoryId ?? REPO_ID, full_name: REPO },
    workflow_run: {
      id: 12345,
      name: options.name ?? title,
      display_title: options.displayTitle ?? title,
      path: options.path ?? ".github/workflows/pr.yml",
      event: options.event ?? "pull_request",
      conclusion: options.conclusion ?? "success",
      head_sha: headSha,
      html_url: "https://github.com/gemastik2026/gemastik/actions/runs/12345",
      repository: { id: options.repositoryId ?? REPO_ID, full_name: REPO },
      head_repository: { id: REPO_ID, full_name: REPO },
      app: {
        id: options.publisherId ?? 15368,
        slug: options.publisherLogin ?? "github-actions",
      },
      pull_requests: [
        {
          number: options.prNumber ?? 142,
          head: { sha: headSha },
          base: { sha: options.baseSha ?? BASE, ref: "staging" },
        },
      ],
    },
  };
}

void test("parser perintah menerima satu baris dan menolak multiline atau argumen tambahan", () => {
  assert.equal(parsePreviewCommand("/preview"), "preview");
  assert.equal(parsePreviewCommand("  /preview takeover  "), "takeover");
  assert.equal(parsePreviewCommand("/preview extend"), "extend");
  assert.equal(parsePreviewCommand("/preview rebuild"), "rebuild");
  assert.equal(parsePreviewCommand("/preview stop"), "stop");
  assert.equal(parsePreviewCommand("/preview approve"), "approve");
  assert.equal(parsePreviewCommand("/preview\n"), "preview");
  assert.equal(parsePreviewCommand("/preview extend sekarang"), null);
  assert.equal(parsePreviewCommand("/preview\nextend"), null);
  assert.equal(parsePreviewCommand("/preview force"), null);
  assert.equal(commandPermissionRequirement("takeover"), "maintain");
  assert.equal(commandPermissionRequirement("approve"), "maintain");
  assert.equal(commandPermissionRequirement("extend"), "manage");
  const ownerAccess = (role: RepositoryPermission): RepositoryAccess => ({
    role,
    userId: 141229114,
  });
  assert.equal(authorizePreviewCommand(CONTRACT, "preview", ownerAccess("write"), 141229114), true);
  assert.equal(
    authorizePreviewCommand(CONTRACT, "preview", ownerAccess("triage"), 141229114),
    false,
  );
  assert.equal(
    authorizePreviewCommand(CONTRACT, "takeover", ownerAccess("write"), 141229114),
    false,
  );
  assert.equal(
    authorizePreviewCommand(CONTRACT, "takeover", ownerAccess("maintain"), 141229114),
    true,
  );
  assert.equal(authorizePreviewCommand(CONTRACT, "approve", ownerAccess("admin"), 141229114), true);
  assert.equal(
    authorizePreviewCommand(CONTRACT, "preview", { role: "admin", userId: 999 }, 141229114),
    false,
  );
  assert.equal(authorizePreviewCommand(CONTRACT, "preview", ownerAccess("admin"), 999), false);
});

void test("verifikasi tanda tangan webhook memakai HMAC atas body asli", () => {
  const body = '{"halo":"dunia ü"}';
  const signature = sign(body);
  assert.equal(verifyWebhookSignature(SECRET, body, signature), true);
  assert.equal(verifyWebhookSignature(SECRET, Buffer.from(body, "utf8"), signature), true);
  assert.equal(verifyWebhookSignature(SECRET, `${body} `, signature), false);
  assert.equal(verifyWebhookSignature(SECRET, body, "sha256=abc"), false);
  assert.equal(verifyWebhookSignature("", body, signature), false);
});

void test("webhook menyimpan delivery dan perintah, menduplikasi, dan menolak bot atau izin rendah", async () => {
  await withContext(async ({ queue, api, deps, clock }) => {
    api.permissions.set("reviewer", "write");
    const first = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-1",
      commentPayload("/preview"),
    );
    assert.equal(first.status, 202);
    assert.equal(first.body["command"], "preview");
    const subscription = queue.getSubscription(REPO_ID, 142);
    assert.ok(subscription);
    assert.equal(subscription.active, true);
    assert.equal(subscription.requestSource, "command");
    assert.equal(
      queue.listPendingOutbox().some((entry) => entry.kind === "label_add"),
      true,
    );
    assert.equal(
      queue.listPendingOutbox().some((entry) => entry.kind === "comment_update"),
      true,
    );
    const duplicateDelivery = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-1",
      commentPayload("/preview"),
    );
    assert.equal(duplicateDelivery.status, 200);
    assert.equal(duplicateDelivery.body["duplicate"], true);
    const duplicateCommand = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-2",
      commentPayload("/preview"),
    );
    assert.equal(duplicateCommand.status, 202);
    assert.equal(duplicateCommand.body["duplicate"], true);
    const bot = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-3",
      commentPayload("/preview stop", { senderLogin: "gemastik-preview[bot]", senderType: "Bot" }),
    );
    assert.equal(bot.body["ignored"], "bot");
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    api.permissions.set("low", "read");
    const denied = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-4",
      commentPayload("/preview", { commentId: 90, senderLogin: "low" }),
    );
    assert.equal(denied.body["ignored"], "permission");
    clock.value = new Date(clock.value.getTime() + 1000);
    const invalidSignature = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-5",
      commentPayload("/preview stop", { commentId: 91 }),
      "sha256=" + "0".repeat(64),
    );
    assert.equal(invalidSignature.status, 401);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
  });
});

void test("perintah extend, rebuild, takeover, approve, dan stop memakai izin aktual dan idempoten", async () => {
  await withContext(async ({ queue, api, deps, clock }) => {
    api.permissions.set("reviewer", "write");
    api.permissions.set("maintainer", "maintain");
    api.permissions.set("admin", "admin");
    queue.subscribePreview({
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
      source: "label",
      now: clock.value,
    });
    for (const check of CONTRACT.requiredChecks) {
      queue.recordValidationCheck({
        repositoryId: REPO_ID,
        prNumber: 142,
        headSha: SHA_A,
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
    const extend = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-extend",
      commentPayload("/preview extend", { commentId: 80 }),
    );
    assert.equal(extend.body["command"], "extend");
    assert.equal(
      queue.getSubscription(REPO_ID, 142)?.expiresAt,
      new Date(clock.value.getTime() + CONTRACT.sessionTtlMs + CONTRACT.extendTtlMs).toISOString(),
    );
    const rebuild = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-rebuild",
      commentPayload("/preview rebuild", { commentId: 81 }),
    );
    assert.equal(rebuild.body["command"], "rebuild");
    assert.equal(queue.getActiveSession()?.stopReason, "rebuild");
    api.pullRequest = { ...api.pullRequest, headSha: SHA_A };
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_A,
      checkName: "pr-validation",
      passed: true,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: clock.value,
    });
    const approve = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-approve",
      commentPayload("/preview approve", {
        commentId: 82,
        senderLogin: "admin",
      }),
    );
    assert.equal(approve.body["command"], "approve");
    const takeoverDenied = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-takeover-denied",
      commentPayload("/preview takeover", { commentId: 83, senderLogin: "reviewer" }),
    );
    assert.equal(takeoverDenied.body["ignored"], "permission");
    const stop = await sendWebhook(
      deps,
      "issue_comment",
      "delivery-stop",
      commentPayload("/preview stop", { commentId: 84 }),
    );
    assert.equal(stop.body["command"], "stop");
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, false);
  });
});

void test("event pull request menangani label, push, penutupan, perubahan target, dan mengabaikan bot", async () => {
  await withContext(async ({ queue, deps, clock }) => {
    const labeled = await sendWebhook(deps, "pull_request", "pr-1", prPayload("labeled"));
    assert.equal(labeled.body["label"], "labeled");
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    const botUnlabel = await sendWebhook(deps, "pull_request", "pr-2", {
      ...prPayload("unlabeled"),
      sender: { id: 99, login: "preview-app[bot]", type: "Bot" },
    });
    assert.equal(botUnlabel.body["ignored"], "bot");
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    clock.value = new Date(clock.value.getTime() + 1000);
    const push = await sendWebhook(
      deps,
      "pull_request",
      "pr-3",
      prPayload("synchronize", {
        head: { sha: SHA_B, repo: { id: 999, full_name: "fork/gemastik" } },
        base: { ref: "staging", sha: BASE },
      }),
    );
    assert.equal(push.body["action"], "push");
    assert.equal(queue.getSubscription(REPO_ID, 142)?.headSha, SHA_B);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.isFork, true);
    const targetChanged = await sendWebhook(
      deps,
      "pull_request",
      "pr-4",
      prPayload("edited", { base: { ref: "main", sha: BASE } }),
    );
    assert.equal(targetChanged.body["action"], "target_changed");
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, false);
    const merged = await sendWebhook(
      deps,
      "pull_request",
      "pr-5",
      prPayload("closed", { state: "closed", merged: true }),
    );
    assert.equal(merged.body["action"], "closed");
  });
});

void test("verifikasi workflow_run membutuhkan judul run, path, event, penerbit, SHA, dan PR staging yang cocok", () => {
  const valid = verifyWorkflowRunValidation(CONTRACT, workflowPayload());
  assert.equal(valid.ok, true);
  assert.equal(valid.outcome.check.name, "pr-validation");
  assert.equal(valid.outcome.passed, true);
  assert.equal(
    verifyWorkflowRunValidation(CONTRACT, workflowPayload({ publisherId: 1 })).ok,
    false,
  );
  assert.equal(
    verifyWorkflowRunValidation(CONTRACT, workflowPayload({ publisherLogin: "penyusup" })).ok,
    false,
  );
  assert.equal(
    verifyWorkflowRunValidation(CONTRACT, workflowPayload({ path: ".github/workflows/evil.yml" }))
      .ok,
    false,
  );
  assert.equal(verifyWorkflowRunValidation(CONTRACT, workflowPayload({ event: "push" })).ok, false);
  const failed = verifyWorkflowRunValidation(CONTRACT, workflowPayload({ conclusion: "failure" }));
  assert.equal(failed.ok, true);
  assert.equal(failed.outcome.passed, false);
  assert.match(failed.outcome.failureReason ?? "", /failure/);
  assert.equal(
    verifyWorkflowRunValidation(
      CONTRACT,
      workflowPayload({
        name: "Trusted quality policy",
        path: ".github/workflows/trusted-quality.yml",
        event: "workflow_run",
      }),
    ).ok,
    false,
  );
  const metadataPayload = workflowPayload();
  const metadataRun = metadataPayload["workflow_run"];
  assert.ok(isRecord(metadataRun));
  assert.equal(
    verifyWorkflowRunValidation(CONTRACT, {
      ...metadataPayload,
      workflow_run: { ...metadataRun, display_title: "Metadata PR #142" },
    }).ok,
    false,
  );
  assert.equal(
    verifyWorkflowRunValidation(CONTRACT, workflowPayload({ displayTitle: "Validasi PR #143" })).ok,
    false,
  );
  const missingTitleRun: Record<string, unknown> = { ...metadataRun };
  delete missingTitleRun["display_title"];
  assert.equal(
    verifyWorkflowRunValidation(CONTRACT, {
      ...metadataPayload,
      workflow_run: missingTitleRun,
    }).ok,
    false,
  );
});

void test("verifikasi commit status trusted-quality-policy mengikat penerbit, SHA, target run, PR, base, dan attempt", () => {
  const expected = {
    repositoryId: REPO_ID,
    repository: REPO,
    prNumber: 142,
    headSha: SHA_A,
    baseSha: BASE,
  };
  const baseStatus: GitHubCommitStatus = {
    context: "trusted-quality-policy",
    state: "success",
    sha: SHA_A,
    creatorId: 41898282,
    creatorLogin: "github-actions[bot]",
    targetUrl: `https://github.com/${REPO}/actions/runs/555?pr=142&head=${SHA_A}&base=${BASE}&attempt=2`,
    description: "lolos",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const valid = verifyCommitStatusValidation(CONTRACT, baseStatus, expected);
  assert.equal(valid.ok, true);
  assert.equal(valid.outcome.check.name, "trusted-quality-policy");
  assert.equal(valid.outcome.passed, true);
  assert.equal(valid.outcome.runUrl, baseStatus.targetUrl);
  const rejected: GitHubCommitStatus[] = [
    { ...baseStatus, creatorId: 15368 },
    { ...baseStatus, creatorLogin: "penyusup" },
    { ...baseStatus, context: "trusted-quality-policy-lain" },
    { ...baseStatus, sha: SHA_B },
    { ...baseStatus, targetUrl: null },
    {
      ...baseStatus,
      targetUrl: `https://evil.example/${REPO}/actions/runs/555?pr=142&head=${SHA_A}&base=${BASE}&attempt=2`,
    },
    {
      ...baseStatus,
      targetUrl: `https://github.com/${REPO}/actions/runs/555?pr=143&head=${SHA_A}&base=${BASE}&attempt=2`,
    },
    {
      ...baseStatus,
      targetUrl: `https://github.com/${REPO}/actions/runs/555?pr=142&head=${SHA_A}&base=${BASE}&attempt=0`,
    },
    {
      ...baseStatus,
      targetUrl: `https://github.com/${REPO}/actions/runs/555?pr=142&head=${SHA_A}&base=${SHA_B}&attempt=1`,
    },
  ];
  for (const status of rejected) {
    assert.equal(verifyCommitStatusValidation(CONTRACT, status, expected).ok, false);
  }
  assert.equal(
    verifyCommitStatusValidation(CONTRACT, { ...baseStatus, state: "pending" }, expected).ok,
    false,
  );
  const failed = verifyCommitStatusValidation(
    CONTRACT,
    { ...baseStatus, state: "failure" },
    expected,
  );
  assert.equal(failed.ok, true);
  assert.equal(failed.outcome.passed, false);
  assert.match(failed.outcome.failureReason ?? "", /failure/);
});

void test("dua workflow sukses diperlukan sebelum kandidat siap dan kegagalan mempertahankan preview aktif", async () => {
  await withContext(async ({ queue, api, deps, clock }) => {
    queue.subscribePreview({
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
      source: "label",
      now: clock.value,
    });
    const first = await sendWebhook(deps, "workflow_run", "wf-1", workflowPayload());
    assert.equal(first.status, 202);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
    const statusVerification = verifyCommitStatusValidation(
      CONTRACT,
      {
        context: "trusted-quality-policy",
        state: "success",
        sha: SHA_A,
        creatorId: 41898282,
        creatorLogin: "github-actions[bot]",
        targetUrl: `https://github.com/${REPO}/actions/runs/777?pr=142&head=${SHA_A}&base=${BASE}&attempt=1`,
        description: "lolos",
        updatedAt: "2026-01-01T00:00:00Z",
      },
      {
        repositoryId: REPO_ID,
        repository: REPO,
        prNumber: 142,
        headSha: SHA_A,
        baseSha: BASE,
      },
    );
    assert.equal(statusVerification.ok, true);
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_A,
      checkName: statusVerification.outcome.check.name,
      passed: statusVerification.outcome.passed,
      runUrl: statusVerification.outcome.runUrl,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: clock.value,
    });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_passed");
    clock.value = new Date(clock.value.getTime() + 1000);
    queue.recordPush({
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
      now: clock.value,
    });
    const fail = await sendWebhook(
      deps,
      "workflow_run",
      "wf-3",
      workflowPayload({ headSha: SHA_B, conclusion: "failure" }),
    );
    assert.equal(fail.status, 202);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "ci_failed");
    assert.match(queue.getSubscription(REPO_ID, 142)?.runUrl ?? "", /actions\/runs\/12345/);
    api.pullRequest = { ...api.pullRequest, headSha: SHA_B };
  });
});

void test("komentar tunggal menampilkan SHA aktif terpisah dari kandidat gagal serta menghapus tautan saat berhenti", async () => {
  await withContext(({ queue, clock }) => {
    const t0 = new Date("2026-01-01T14:40:00Z");
    clock.value = t0;
    queue.subscribePreview({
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
      source: "label",
      now: t0,
    });
    for (const check of CONTRACT.requiredChecks) {
      queue.recordValidationCheck({
        repositoryId: REPO_ID,
        prNumber: 142,
        headSha: SHA_A,
        checkName: check.name,
        passed: true,
        requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
        now: t0,
      });
    }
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
      now: t0,
    });
    queue.markSessionReady({
      sessionId: session.id,
      generation: session.generation,
      platformHostname: "pr-142.preview.localhost",
      ppidHostname: "ppid-pr-142.preview.localhost",
      environment: "preview-pr-142",
      sessionTtlMs: 2 * 60 * 60 * 1000,
      maxSessionTtlMs: 6 * 60 * 60 * 1000,
      now: t0,
    });
    const activeComment = renderPreviewComment(queue, CONTRACT, REPO_ID, 142);
    assert.ok(activeComment);
    assert.match(
      activeComment,
      /🟢 Preview PR #142 aktif · commit `aaaaaaa` · berakhir pukul 23\.40 WIB/,
    );
    assert.match(activeComment, /\[Buka Platform\]\(https:\/\/pr-142\.preview\.localhost:13443\)/);
    assert.match(activeComment, /\[Buka PPID\]\(https:\/\/ppid-pr-142\.preview\.localhost:13443\)/);
    assert.match(activeComment, /\/preview extend/);
    queue.recordPush({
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
      now: new Date(t0.getTime() + 1000),
    });
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_B,
      checkName: "pr-validation",
      passed: false,
      failureReason: "unit test gagal",
      runUrl: "https://github.com/gemastik2026/gemastik/actions/runs/9",
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: new Date(t0.getTime() + 2000),
    });
    const mixedComment = renderPreviewComment(queue, CONTRACT, REPO_ID, 142);
    assert.ok(mixedComment);
    assert.match(mixedComment, /commit `aaaaaaa`/);
    assert.match(mixedComment, /Validasi commit `bbbbbbb` gagal: unit test gagal/);
    assert.match(mixedComment, /Lihat run/);
    queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: new Date(t0.getTime() + 3000),
    });
    const stopped = renderPreviewComment(queue, CONTRACT, REPO_ID, 142);
    assert.ok(stopped);
    assert.doesNotMatch(stopped, /Buka Platform|Buka PPID/);
    assert.match(stopped, /tidak aktif/);
    assert.match(stopped, /\/preview/);
  });
});

void test("antrean menampilkan posisi, alasan menunggu, dan jenis pekerjaan aktif", async () => {
  await withContext(({ queue }) => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    queue.subscribePreview({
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
      source: "label",
      now: t0,
    });
    queue.subscribePreview({
      repositoryId: REPO_ID,
      repository: REPO,
      prNumber: 143,
      headSha: SHA_B,
      baseSha: BASE,
      targetBranch: "staging",
      headRepositoryId: REPO_ID,
      headRepository: REPO,
      isFork: false,
      actorId: 10,
      actorLogin: "reviewer",
      source: "label",
      now: new Date(t0.getTime() + 1000),
    });
    for (const pr of [142, 143]) {
      for (const check of CONTRACT.requiredChecks) {
        queue.recordValidationCheck({
          repositoryId: REPO_ID,
          prNumber: pr,
          headSha: pr === 142 ? SHA_A : SHA_B,
          checkName: check.name,
          passed: true,
          requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
          now: new Date(t0.getTime() + 2000),
        });
      }
    }
    queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 100,
      runAttempt: 1,
      candidateSha: SHA_C,
      expectedMainSha: SHA_A,
      now: t0,
    });
    const candidate = queue.dequeueReservationCandidate();
    assert.ok(candidate);
    assert.equal(candidate.session.kind, "nightly");
    const line = renderPreviewComment(queue, CONTRACT, REPO_ID, 143);
    assert.ok(line);
    assert.match(line, /antrean posisi 2/);
    assert.match(line, /menunggu nightly/);
  });
});

void test("outbox mengirim label, satu komentar yang diperbarui, dan lifecycle deployment yang benar", async () => {
  await withContext(async ({ queue, api, clock }) => {
    queue.subscribePreview({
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
      source: "label",
      now: clock.value,
    });
    for (const check of CONTRACT.requiredChecks) {
      queue.recordValidationCheck({
        repositoryId: REPO_ID,
        prNumber: 142,
        headSha: SHA_A,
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
    queue.enqueueDeploymentEvent({
      dedupeKey: `deployment:create:${String(session.id)}:${String(session.generation)}`,
      repositoryId: REPO_ID,
      prNumber: 142,
      payload: {
        action: "create",
        sessionId: session.id,
        generation: session.generation,
        ref: SHA_A,
        environment: "preview-pr-142",
      },
      now: clock.value,
    });
    queue.enqueueDeploymentEvent({
      dedupeKey: `deployment:success:${String(session.id)}:${String(session.generation)}`,
      repositoryId: REPO_ID,
      prNumber: 142,
      payload: {
        action: "status",
        sessionId: session.id,
        generation: session.generation,
        state: "success",
        environmentUrl: "https://pr-142.preview.localhost:13443",
        ref: SHA_A,
      },
      now: clock.value,
    });
    const first = await flushPreviewOutbox({
      queue,
      contract: CONTRACT,
      api,
      now: () => clock.value,
    });
    assert.equal(first.failed, 0);
    assert.equal(api.comments.size, 1);
    assert.equal(api.labels.has(142), true);
    assert.equal(api.deployments.length, 1);
    const deployment = api.deployments[0];
    assert.ok(deployment);
    assert.equal(deployment["ref"], SHA_A);
    assert.equal(deployment["environment"], "preview-pr-142");
    assert.equal(api.deploymentStatuses.length, 1);
    const successStatus = api.deploymentStatuses[0];
    assert.ok(successStatus);
    assert.equal(successStatus["state"], "success");
    assert.equal(successStatus["environmentUrl"], "https://pr-142.preview.localhost:13443");
    assert.equal(queue.getActiveSession()?.deploymentId, 900);
    clock.value = new Date(clock.value.getTime() + 1000);
    queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: clock.value,
    });
    const second = await flushPreviewOutbox({
      queue,
      contract: CONTRACT,
      api,
      now: () => clock.value,
    });
    assert.equal(second.failed, 0);
    assert.equal(api.comments.size, 1);
    const body = [...api.comments.values()][0] ?? "";
    assert.doesNotMatch(body, /Buka Platform/);
    assert.equal(api.labels.has(142), false);
    assert.equal(api.deploymentStatuses.at(-1)?.["state"], "inactive");
  });
});

void test("API GitHub fetch memakai endpoint benar, deployment nonproduksi, dan environment_url hanya saat sukses", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const responses: unknown[] = [
    { permission: "write", role_name: "maintain", user: { id: 141229114, login: "reviewer" } },
    {
      id: 22,
      number: 142,
      state: "open",
      merged: false,
      base: { ref: "staging", sha: BASE },
      head: { sha: SHA_A, repo: { id: REPO_ID, full_name: REPO } },
    },
    { id: 700 },
    { id: 901, ref: SHA_A, environment: "preview-pr-142" },
    {},
    {},
    {},
    {},
    {},
    {},
  ];
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const payload = responses.shift();
    return Promise.resolve(
      new Response(JSON.stringify(payload ?? {}), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  const requestBody = (init: RequestInit | undefined): unknown => {
    const body = init?.body;
    if (typeof body !== "string") return null;
    return JSON.parse(body) as unknown;
  };
  const api = createFetchPreviewGitHubApi({
    tokenProvider: () => Promise.resolve("token-uji"),
    apiBaseUrl: "https://api.github.test",
    fetchImpl,
  });
  assert.deepEqual(await api.getRepositoryPermission(REPO, "reviewer"), {
    role: "maintain",
    userId: 141229114,
  });
  const pr = await api.getPullRequest(REPO, 142);
  assert.equal(pr.headSha, SHA_A);
  const comment = await api.createComment(REPO, 142, "halo");
  assert.equal(comment.id, 700);
  const deployment = await api.createDeployment({
    repository: REPO,
    ref: SHA_A,
    environment: "preview-pr-142",
    description: "Preview sementara nonproduksi",
  });
  assert.equal(deployment.id, 901);
  const createCall = calls[3];
  assert.ok(createCall);
  assert.match(createCall.url, /\/repos\/gemastik2026\/gemastik\/deployments$/);
  const createBody = requestBody(createCall.init);
  assert.ok(isRecord(createBody));
  assert.equal(createBody["ref"], SHA_A);
  assert.equal(createBody["auto_merge"], false);
  assert.equal(createBody["transient_environment"], true);
  assert.equal(createBody["production_environment"], false);
  await api.createDeploymentStatus({
    repository: REPO,
    deploymentId: 901,
    state: "success",
    description: "siap",
    environmentUrl: "https://pr-142.preview.localhost:13443",
  });
  const statusCall = calls[4];
  assert.ok(statusCall);
  assert.match(statusCall.url, /\/deployments\/901\/statuses$/);
  const statusBody = requestBody(statusCall.init);
  assert.ok(isRecord(statusBody));
  assert.equal(statusBody["environment_url"], "https://pr-142.preview.localhost:13443");
  await api.createDeploymentStatus({
    repository: REPO,
    deploymentId: 901,
    state: "inactive",
    description: "dicabut",
  });
  const inactiveCall = calls[5];
  assert.ok(inactiveCall);
  const inactiveBody = requestBody(inactiveCall.init);
  assert.ok(isRecord(inactiveBody));
  assert.equal("environment_url" in inactiveBody, false);
});

void test("konfigurasi supervisor preview dan siklus tertutup gagal aman tanpa adapter", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-supervisor-"));
  try {
    const contractFile = fileURLToPath(
      new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
    );
    const config = validatePreviewSupervisorConfig({
      schemaVersion: 1,
      stateRoot: root,
      contractFile,
      intervalMs: 1000,
    });
    assert.equal(config.adapterModule, null);
    assert.throws(
      () => validatePreviewSupervisorConfig({ ...config, intervalMs: 10 }),
      /intervalMs/,
    );
    const logs: string[] = [];
    const code = await runPreviewSupervisor({
      config,
      env: { GEMASTIK_PREVIEW_STATE_ROOT: root, GEMASTIK_PREVIEW_CONTRACT: contractFile },
      api: new FakeGitHubApi(),
      log: (line) => logs.push(line),
      maxCycles: 1,
    });
    assert.equal(code, 0);
    assert.equal(logs.length, 2);
    assert.match(logs[0] ?? "", /supervisor_start/);
    assert.match(logs[1] ?? "", /supervisor_tick/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("kegagalan komentar atau label tidak membuat sesi kedua dan tidak menghambat penghentian", async () => {
  await withContext(async ({ queue, api, clock }) => {
    queue.subscribePreview({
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
      source: "label",
      now: clock.value,
    });
    api.failComment = true;
    api.failLabel = true;
    const result = await flushPreviewOutbox({
      queue,
      contract: CONTRACT,
      api,
      now: () => clock.value,
    });
    assert.ok(result.failed >= 2);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    queue.stopPreview({
      repositoryId: REPO_ID,
      prNumber: 142,
      reason: "stop",
      now: clock.value,
    });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, false);
    queue.recordValidationCheck({
      repositoryId: REPO_ID,
      prNumber: 142,
      headSha: SHA_A,
      checkName: "pr-validation",
      passed: true,
      requiredChecks: CONTRACT.requiredChecks.map((entry) => entry.name),
      now: clock.value,
    });
    assert.equal(queue.getSubscription(REPO_ID, 142)?.active, false);
    assert.equal(queue.getSubscription(REPO_ID, 142)?.candidateState, "waiting_ci");
  });
});

void test("API GitHub fetch membaca daftar commit status dengan paginasi dan creator", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    return Promise.resolve(
      new Response(
        JSON.stringify([
          {
            context: "trusted-quality-policy",
            state: "success",
            sha: SHA_A,
            creator: { id: 41898282, login: "github-actions[bot]" },
            target_url: `https://github.com/${REPO}/actions/runs/555?pr=142&head=${SHA_A}&base=${BASE}&attempt=1`,
            description: "lolos",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  };
  const api = createFetchPreviewGitHubApi({
    tokenProvider: () => Promise.resolve("token-uji"),
    apiBaseUrl: "https://api.github.test",
    fetchImpl,
  });
  const statuses = await api.listCommitStatuses(REPO, SHA_A, 2);
  assert.equal(
    calls[0],
    `https://api.github.test/repos/${REPO}/commits/${SHA_A}/statuses?per_page=100&page=2`,
  );
  assert.equal(statuses.length, 1);
  const firstStatus = statuses[0];
  assert.ok(firstStatus);
  assert.equal(firstStatus.context, "trusted-quality-policy");
  assert.equal(firstStatus.creatorId, 41898282);
  assert.equal(firstStatus.creatorLogin, "github-actions[bot]");
  assert.match(firstStatus.targetUrl ?? "", /\/actions\/runs\/555/);
});
