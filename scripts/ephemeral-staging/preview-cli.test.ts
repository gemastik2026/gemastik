import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { runPreviewCli } from "./preview-cli.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import { isRecord } from "./util.ts";

const CONTRACT_FILE = fileURLToPath(
  new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
);
const CONTRACT = loadPreviewContract(CONTRACT_FILE);
const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function stdinOf(text: string): AsyncIterable<Buffer> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<Buffer, undefined> {
      let done = false;
      return {
        next(): Promise<IteratorResult<Buffer, undefined>> {
          if (done) return Promise.resolve({ done: true, value: undefined });
          done = true;
          return Promise.resolve({ done: false, value: Buffer.from(text, "utf8") });
        },
      };
    },
  };
}

async function runCli(
  argv: string[],
  stateRoot: string,
  request: Record<string, unknown> | string,
  timeoutMs = "0",
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runPreviewCli(argv, {
    stdin: stdinOf(typeof request === "string" ? request : JSON.stringify(request)),
    stdout: {
      write(text: string) {
        stdout += text;
      },
    },
    stderr: {
      write(text: string) {
        stderr += text;
      },
    },
    env: {
      GEMASTIK_PREVIEW_STATE_ROOT: stateRoot,
      GEMASTIK_PREVIEW_CONTRACT: CONTRACT_FILE,
      GEMASTIK_PREVIEW_RESERVE_TIMEOUT_MS: timeoutMs,
    },
    loadContract: () => CONTRACT,
    sleep: () => Promise.resolve(),
  });
  return { code, stdout, stderr };
}

function reservationRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repository: REPO,
    repositoryId: REPO_ID,
    workflowRef: `${REPO}/.github/workflows/nightly.yml@refs/heads/main`,
    event: "schedule",
    ref: "refs/heads/main",
    runId: 9001,
    runAttempt: 1,
    candidateSha: SHA_A,
    expectedMainSha: SHA_B,
    ...overrides,
  };
}

void test("CLI reservasi nightly idempoten, memvalidasi sumber, dan dapat dibatalkan", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-cli-"));
  try {
    const first = await runCli(["nightly-reserve"], root, reservationRequest());
    assert.equal(first.code, 0, first.stderr);
    const parsed: unknown = JSON.parse(first.stdout);
    assert.ok(isRecord(parsed));
    assert.equal(parsed["status"], "waiting");
    const repeat = await runCli(["nightly-reserve"], root, reservationRequest());
    assert.equal(repeat.code, 0, repeat.stderr);
    const repeatParsed: unknown = JSON.parse(repeat.stdout);
    assert.ok(isRecord(repeatParsed));
    assert.equal(repeatParsed["reservationId"], parsed["reservationId"]);
    const conflict = await runCli(
      ["nightly-reserve"],
      root,
      reservationRequest({ candidateSha: SHA_B }),
    );
    assert.equal(conflict.code, 1);
    assert.match(conflict.stderr, /tidak cocok/);
    const wrongWorkflow = await runCli(
      ["nightly-reserve"],
      root,
      reservationRequest({
        runId: 9002,
        workflowRef: `${REPO}/.github/workflows/pr.yml@refs/heads/main`,
      }),
    );
    assert.equal(wrongWorkflow.code, 1);
    assert.match(wrongWorkflow.stderr, /workflowRef/);
    const invalidJson = await runCli(["nightly-reserve"], root, "{bukan json");
    assert.equal(invalidJson.code, 1);
    const status = await runCli(["nightly-status"], root, {
      repository: REPO,
      repositoryId: REPO_ID,
      runId: 9001,
      runAttempt: 1,
    });
    assert.equal(status.code, 0, status.stderr);
    const cancelled = await runCli(["nightly-cancel"], root, {
      repository: REPO,
      repositoryId: REPO_ID,
      runId: 9001,
      runAttempt: 1,
    });
    assert.equal(cancelled.code, 0, cancelled.stderr);
    const queue = new PreviewQueueStore({ stateRoot: root });
    try {
      assert.equal(queue.getNightlyReservation(REPO_ID, 9001, 1)?.status, "cancelled");
    } finally {
      queue.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("CLI pelepasan nightly menolak sebelum cleanup dan runner terverifikasi", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-cli-release-"));
  const queue = new PreviewQueueStore({ stateRoot: root });
  try {
    queue.registerNightlyReservation({
      repositoryId: REPO_ID,
      repository: REPO,
      runId: 9100,
      runAttempt: 1,
      candidateSha: SHA_A,
      expectedMainSha: SHA_B,
      now: new Date("2026-01-01T00:00:00Z"),
    });
    const candidate = queue.dequeueReservationCandidate();
    assert.ok(candidate);
    assert.equal(candidate.session.kind, "nightly");
    const releaseRequest = {
      repository: REPO,
      repositoryId: REPO_ID,
      runId: 9100,
      runAttempt: 1,
    };
    const beforeCleanup = await runCli(["nightly-release"], root, {
      ...releaseRequest,
      runnerRemoved: true,
    });
    assert.equal(beforeCleanup.code, 1);
    assert.match(beforeCleanup.stderr, /Cleanup host belum terverifikasi/);
    queue.recordNightlyCleanupResult({
      repositoryId: REPO_ID,
      runId: 9100,
      runAttempt: 1,
      ok: true,
      now: new Date("2026-01-01T00:01:00Z"),
    });
    const withoutRunner = await runCli(["nightly-release"], root, {
      ...releaseRequest,
      runnerRemoved: false,
    });
    assert.equal(withoutRunner.code, 1);
    assert.match(withoutRunner.stderr, /Penghapusan runner/);
    const released = await runCli(["staging-release"], root, {
      ...releaseRequest,
      runnerRemoved: true,
    });
    assert.equal(released.code, 0, released.stderr);
    assert.equal(queue.getNightlyReservation(REPO_ID, 9100, 1)?.status, "released");
    assert.equal(queue.getSession(candidate.session.id)?.status, "cleaned");
    const repeat = await runCli(["staging-release"], root, {
      ...releaseRequest,
      runnerRemoved: true,
    });
    assert.equal(repeat.code, 0, repeat.stderr);
  } finally {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test("CLI menolak argumen tambahan dan perintah tak dikenal", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-cli-bad-"));
  try {
    const unknown = await runCli(["start"], root, {});
    assert.equal(unknown.code, 2);
    const extra = await runCli(["nightly-reserve", "--force"], root, {});
    assert.equal(extra.code, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
