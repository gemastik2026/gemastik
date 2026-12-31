import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createGitPreviewSourceProvider } from "./preview-source.ts";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}

void test("source provider mengambil refs pull, memverifikasi SHA, mengarsipkan, dan membersihkan workdir", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "preview-source-"));
  const work = path.join(root, "work");
  const remote = path.join(root, "remote.git");
  const seedRepo = path.join(root, "repo");
  try {
    execFileSync("git", ["init", "--bare", "-q", remote]);
    execFileSync("git", ["init", "-q", seedRepo]);
    git(seedRepo, ["config", "user.email", "test@example.invalid"]);
    git(seedRepo, ["config", "user.name", "Test"]);
    writeFileSync(path.join(seedRepo, "hello.txt"), "halo\n", "utf8");
    git(seedRepo, ["add", "hello.txt"]);
    git(seedRepo, ["commit", "-q", "-m", "awal"]);
    const sha = git(seedRepo, ["rev-parse", "HEAD"]);
    git(seedRepo, ["remote", "add", "origin", remote]);
    git(seedRepo, ["push", "-q", "origin", "HEAD:refs/pull/142/head"]);
    const provider = createGitPreviewSourceProvider({ remoteUrl: () => remote });
    const result = await provider({
      repository: "gemastik2026/gemastik",
      prNumber: 142,
      candidateSha: sha,
      workspaceDir: work,
    });
    assert.equal(existsSync(result.archivePath), true);
    assert.equal(existsSync(path.join(work, "source-work")), true);
    await result.cleanup();
    assert.equal(existsSync(path.join(work, "source-work")), false);
    await assert.rejects(
      provider({
        repository: "gemastik2026/gemastik",
        prNumber: 142,
        candidateSha: "0".repeat(40),
        workspaceDir: work,
      }),
      /SHA source tidak cocok/,
    );
    assert.equal(existsSync(path.join(work, "source.tar")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
