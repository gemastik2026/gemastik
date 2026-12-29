import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createFinalizerEvidence,
  makeCleanupEvidence,
  signEvidence,
} from "../scripts/lib/evidence.ts";
import { isRecord } from "../scripts/lib/contracts.ts";
import {
  CORRELATION,
  JOB_ID,
  REPOSITORY,
  REPOSITORY_ID,
  RUNNER_ID,
  cleanupDir,
  commitFile,
  git,
  initRepo,
  tempDir,
  validRunEvidence,
  validStagingEvidence,
} from "./helpers.ts";

const script = fileURLToPath(new URL("../scripts/promotion-gate.ts", import.meta.url));
const hookDir = fileURLToPath(new URL("../hooks", import.meta.url));

void test("CLI promotion-gate memverifikasi bukti satu run lalu mendorong fast-forward lewat hook", async () => {
  const root = tempDir("gemastik-promote-");
  const local = initRepo();
  const server = createServer((request, response) => {
    assert.match(request.url ?? "", /\/commits\/[0-9a-f]{40}\/statuses\?per_page=100&page=1$/);
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify([
        {
          id: 12345,
          state: "success",
          context: "nightly-validation",
          target_url: `https://github.com/${REPOSITORY}/actions/runs/100/attempts/1`,
          creator: { id: 4242 },
        },
      ]),
    );
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Port server tes tidak tersedia");
  try {
    const mainSha = commitFile(local, "a.txt", "satu\n");
    git(["checkout", "-q", "-b", "staging"], local);
    const candidateSha = commitFile(local, "b.txt", "dua\n");
    const remote = join(root, "remote.git");
    mkdirSync(remote);
    git(["init", "-q", "--bare", remote], root);
    git(["remote", "add", "origin", remote], local);
    git(
      ["push", "-q", "origin", `${mainSha}:refs/heads/main`, `${candidateSha}:refs/heads/staging`],
      local,
    );
    const bare = join(root, "promotion.git");
    git(["init", "-q", "--bare", bare], root);
    git(["remote", "add", "origin", remote], bare);
    git(
      [
        "fetch",
        "--no-tags",
        "origin",
        "refs/heads/main:refs/heads/main",
        "refs/heads/staging:refs/heads/staging",
      ],
      bare,
    );
    const secret = "integration-signing-key";
    const stagingEvidence = validStagingEvidence({
      candidateSha,
      expectedMainSha: mainSha,
      correlationId: CORRELATION,
    });
    const cleanupPayload = signEvidence(
      makeCleanupEvidence({
        runId: 100,
        runAttempt: 1,
        candidateSha,
        expectedMainSha: mainSha,
        correlationId: CORRELATION,
        created: ["dir:/srv/ephemeral-staging/runs/100-1"],
        completedAt: new Date().toISOString(),
      }),
      secret,
    );
    const finalizer = createFinalizerEvidence({
      cleanupEnvelope: cleanupPayload,
      secret,
      repository: REPOSITORY,
      repositoryId: REPOSITORY_ID,
      runId: 100,
      runAttempt: 1,
      expectedMainSha: mainSha,
      candidateSha,
      correlationId: CORRELATION,
      mode: "warm",
      promotionEnabled: true,
      jobId: JOB_ID,
      runnerId: RUNNER_ID,
      runnerRegistrationRemoved: true,
      stagingEvidence,
      inventory: ["dir:/srv/ephemeral-staging/runs/100-1"],
      finalizedAt: new Date().toISOString(),
    });
    const runFile = join(root, "run.json");
    const identityFile = join(root, "identity.json");
    const stagingFile = join(root, "staging.json");
    const cleanupFile = join(root, "cleanup.json");
    const finalizerFile = join(root, "finalizer.json");
    const outputFile = join(root, "result.json");
    writeFileSync(
      runFile,
      JSON.stringify(
        validRunEvidence({
          workflowSha: mainSha,
          candidateSha,
          correlationId: CORRELATION,
        }),
      ),
    );
    writeFileSync(
      identityFile,
      JSON.stringify({
        kind: "run-identity",
        schemaVersion: 1,
        repository: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        runId: 100,
        runAttempt: 1,
        mainSha,
        candidateSha,
        correlationId: CORRELATION,
        mode: "warm",
        shouldRun: true,
        promotionEnabled: true,
      }),
    );
    writeFileSync(stagingFile, JSON.stringify(stagingEvidence));
    writeFileSync(cleanupFile, JSON.stringify(cleanupPayload));
    writeFileSync(finalizerFile, JSON.stringify(finalizer));
    chmodSync(join(hookDir, "pre-push"), 0o755);
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (resolveRun) => {
        const child = spawn(
          process.execPath,
          [
            script,
            "--bare-repo",
            bare,
            "--repository",
            REPOSITORY,
            "--repository-id",
            String(REPOSITORY_ID),
            "--run-id",
            "100",
            "--run-attempt",
            "1",
            "--expected-main-sha",
            mainSha,
            "--candidate-sha",
            candidateSha,
            "--correlation-id",
            CORRELATION,
            "--promotion-enabled",
            "true",
            "--mode",
            "warm",
            "--run-identity",
            identityFile,
            "--run-evidence",
            runFile,
            "--staging-evidence",
            stagingFile,
            "--cleanup-evidence",
            cleanupFile,
            "--finalizer-evidence",
            finalizerFile,
            "--expected-status-id",
            "12345",
            "--expected-publisher-user-id",
            "4242",
            "--api-url",
            `http://127.0.0.1:${String(address.port)}`,
            "--execute-push",
            "true",
            "--push-remote",
            "origin",
            "--hook-dir",
            hookDir,
            "--output",
            outputFile,
          ],
          {
            env: {
              ...process.env,
              EVIDENCE_HMAC_SECRET: secret,
              GH_TOKEN: "test-token",
            },
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("close", (status) => {
          resolveRun({ status, stdout, stderr });
        });
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const output: unknown = JSON.parse(readFileSync(outputFile, "utf8"));
    assert.ok(isRecord(output));
    assert.equal(output["pushed"], true);
    assert.equal(output["targetMainSha"], candidateSha);
    assert.equal(output["remoteMainSha"], candidateSha);
    assert.equal(output["jobId"], JOB_ID);
    assert.equal(output["runnerId"], RUNNER_ID);
    assert.equal(git(["rev-parse", "refs/heads/main"], remote), candidateSha);
  } finally {
    await new Promise<void>((resolveClose) => {
      server.close(() => {
        resolveClose();
      });
    });
    cleanupDir(root);
    cleanupDir(local);
  }
});
