import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { GitHubPullRequest, PreviewGitHubApi } from "./preview-github.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { createPreviewWebhookServer } from "./preview-webhook.ts";
import { isRecord } from "./util.ts";

const CONTRACT_FILE = fileURLToPath(
  new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA = "a".repeat(40);
const BASE = "b".repeat(40);
const SECRET = "rahasia-webhook-http";

function fakeApi(): PreviewGitHubApi {
  const pullRequest: GitHubPullRequest = {
    number: 142,
    state: "open",
    merged: false,
    baseRef: "staging",
    baseSha: BASE,
    headSha: SHA,
    headRepositoryId: REPO_ID,
    headRepository: REPO,
    htmlUrl: null,
  };
  const noop = (): Promise<void> => Promise.resolve();
  return {
    getRepositoryPermission: () => Promise.resolve("write"),
    getPullRequest: () => Promise.resolve(pullRequest),
    createComment: () => Promise.resolve({ id: 1 }),
    updateComment: noop,
    addLabel: noop,
    removeLabel: noop,
    createDeployment: () => Promise.resolve({ id: 1 }),
    createDeploymentStatus: noop,
  };
}

function payload(): string {
  return JSON.stringify({
    action: "created",
    repository: { id: REPO_ID, full_name: REPO },
    issue: { number: 142, pull_request: { url: "https://api.github.com/pulls/142" } },
    comment: { id: 500, body: "/preview", updated_at: "2026-01-01T00:00:00Z" },
    sender: { id: 10, login: "reviewer", type: "User" },
  });
}

function signature(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body, "utf8").digest("hex")}`;
}

void test("server webhook hanya menerima endpoint, metode, tipe konten, ukuran, dan HMAC yang sah", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-webhook-http-"));
  const server = createPreviewWebhookServer({
    contractFile: CONTRACT_FILE,
    stateRoot: root,
    secret: SECRET,
    api: fakeApi(),
    now: () => new Date("2026-01-01T00:00:00Z"),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  const base = `http://127.0.0.1:${String(address.port)}`;
  const body = payload();
  const headers = {
    "content-type": "application/json",
    "x-github-event": "issue_comment",
    "x-github-delivery": "http-delivery-1",
    "x-hub-signature-256": signature(body),
  };
  try {
    const wrongPath = await fetch(`${base}/`, {
      method: "POST",
      headers,
      body,
    });
    assert.equal(wrongPath.status, 404);
    const wrongMethod = await fetch(`${base}/webhooks/github/preview`, {
      method: "GET",
    });
    assert.equal(wrongMethod.status, 405);
    const wrongContentType = await fetch(`${base}/webhooks/github/preview`, {
      method: "POST",
      headers: { ...headers, "content-type": "text/plain" },
      body,
    });
    assert.equal(wrongContentType.status, 415);
    const invalidSignature = await fetch(`${base}/webhooks/github/preview`, {
      method: "POST",
      headers: { ...headers, "x-hub-signature-256": `sha256=${"0".repeat(64)}` },
      body,
    });
    assert.equal(invalidSignature.status, 401);
    const accepted = await fetch(`${base}/webhooks/github/preview`, {
      method: "POST",
      headers,
      body,
    });
    assert.equal(accepted.status, 202);
    const acceptedBody: unknown = await accepted.json();
    assert.ok(isRecord(acceptedBody));
    assert.equal(acceptedBody["accepted"], true);
    const duplicate = await fetch(`${base}/webhooks/github/preview`, {
      method: "POST",
      headers,
      body,
    });
    assert.equal(duplicate.status, 200);
    const oversized = await fetch(`${base}/webhooks/github/preview`, {
      method: "POST",
      headers,
      body: "x".repeat(1024 * 1024 + 10),
    });
    assert.equal(oversized.status, 413);
    const queue = new PreviewQueueStore({ stateRoot: root });
    try {
      assert.equal(queue.getSubscription(REPO_ID, 142)?.active, true);
    } finally {
      queue.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    rmSync(root, { recursive: true, force: true });
  }
});
