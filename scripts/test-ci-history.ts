import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { checkPrHistory, violationAnnotation } from "./ci/check-pr-history.ts";

const checkerPath = path.join(import.meta.dirname, "ci", "check-pr-history.ts");

const originalGitDir = process.env["GIT_DIR"];
const originalGitWorkTree = process.env["GIT_WORK_TREE"];
const originalGitIndexFile = process.env["GIT_INDEX_FILE"];
delete process.env["GIT_DIR"];
delete process.env["GIT_WORK_TREE"];
delete process.env["GIT_INDEX_FILE"];
process.on("exit", () => {
  if (originalGitDir === undefined) delete process.env["GIT_DIR"];
  else process.env["GIT_DIR"] = originalGitDir;
  if (originalGitWorkTree === undefined) delete process.env["GIT_WORK_TREE"];
  else process.env["GIT_WORK_TREE"] = originalGitWorkTree;
  if (originalGitIndexFile === undefined) delete process.env["GIT_INDEX_FILE"];
  else process.env["GIT_INDEX_FILE"] = originalGitIndexFile;
});

function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["GIT_DIR"];
  delete env["GIT_WORK_TREE"];
  delete env["GIT_INDEX_FILE"];
  delete env["GIT_NO_REPLACE_OBJECTS"];
  return { ...env, ...extra };
}

function git(root: string, args: string[], input?: string): string {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: gitEnv(),
    input,
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} gagal (${String(result.status)}): ${result.stderr}`);
  }
  return result.stdout.trim();
}

function write(root: string, file: string, content: string): void {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function remove(root: string, file: string): void {
  unlinkSync(path.join(root, file));
}

function commit(root: string, message: string): string {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", message]);
  return git(root, ["rev-parse", "HEAD"]);
}

interface TempRepo {
  root: string;
  parent: string;
  base: string;
}

function createRepo(): TempRepo {
  const parent = mkdtempSync(path.join(tmpdir(), "ci-history-"));
  const root = path.join(parent, "repo");
  mkdirSync(root);
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.name", "QA"]);
  git(root, ["config", "user.email", "qa@example.test"]);
  git(root, ["config", "commit.gpgsign", "false"]);
  git(root, ["config", "core.autocrlf", "false"]);
  write(root, "app.txt", "awal\n");
  const base = commit(root, "base");
  return { root, parent, base };
}

function cleanup(repo: TempRepo): void {
  rmSync(repo.parent, { recursive: true, force: true });
}

void test("riwayat bersih dan rentang kosong dinyatakan bersih", () => {
  const repo = createRepo();
  try {
    const clean = (() => {
      write(repo.root, "app.txt", "ubah\n");
      return commit(repo.root, "ubah aplikasi");
    })();
    const result = checkPrHistory({ base: repo.base, head: clean, cwd: repo.root });
    assert.deepEqual(result, { status: "clean", commitsChecked: 1 });
    const empty = checkPrHistory({ base: repo.base, head: repo.base, cwd: repo.root });
    assert.deepEqual(empty, { status: "clean", commitsChecked: 0 });
  } finally {
    cleanup(repo);
  }
});

void test("commit yang memuat plans saja, evidence saja, keduanya, atau campuran ditolak", () => {
  const repo = createRepo();
  try {
    write(repo.root, "plans/rencana.txt", "rencana\n");
    const plansCommit = commit(repo.root, "tambah plans");
    const plansResult = checkPrHistory({ base: repo.base, head: plansCommit, cwd: repo.root });
    assert.equal(plansResult.status, "violations");
    assert.equal(plansResult.violatingCommits, 1);
    assert.deepEqual(plansResult.findings, [{ sha: plansCommit, roots: ["plans"] }]);
    assert.equal(plansResult.remaining, 0);

    git(repo.root, ["reset", "-q", "--hard", repo.base]);
    write(repo.root, "evidence/bukti.txt", "bukti\n");
    const evidenceCommit = commit(repo.root, "tambah evidence");
    const evidenceResult = checkPrHistory({
      base: repo.base,
      head: evidenceCommit,
      cwd: repo.root,
    });
    assert.equal(evidenceResult.status, "violations");
    assert.deepEqual(evidenceResult.findings, [{ sha: evidenceCommit, roots: ["evidence"] }]);

    git(repo.root, ["reset", "-q", "--hard", repo.base]);
    write(repo.root, "plans/a.txt", "a\n");
    write(repo.root, "evidence/b.txt", "b\n");
    const bothCommit = commit(repo.root, "tambah keduanya");
    const bothResult = checkPrHistory({ base: repo.base, head: bothCommit, cwd: repo.root });
    assert.equal(bothResult.status, "violations");
    assert.deepEqual(bothResult.findings, [{ sha: bothCommit, roots: ["plans", "evidence"] }]);

    git(repo.root, ["reset", "-q", "--hard", repo.base]);
    write(repo.root, "plans/c.txt", "c\n");
    write(repo.root, "src/app.ts", "export const value = 1;\n");
    const mixedCommit = commit(repo.root, "campuran");
    const mixedResult = checkPrHistory({ base: repo.base, head: mixedCommit, cwd: repo.root });
    assert.equal(mixedResult.status, "violations");
    assert.deepEqual(mixedResult.findings, [{ sha: mixedCommit, roots: ["plans"] }]);
  } finally {
    cleanup(repo);
  }
});

void test("tambah lalu hapus di commit akhir dan rename keluar tetap gagal", () => {
  const repo = createRepo();
  try {
    write(repo.root, "plans/sementara.txt", "isi\n");
    const leak = commit(repo.root, "tambah plans");
    remove(repo.root, "plans/sementara.txt");
    const deletion = commit(repo.root, "hapus plans");
    const result = checkPrHistory({ base: repo.base, head: deletion, cwd: repo.root });
    assert.equal(result.status, "violations");
    assert.equal(result.commitsChecked, 2);
    assert.equal(result.violatingCommits, 1);
    assert.deepEqual(result.findings, [{ sha: leak, roots: ["plans"] }]);

    git(repo.root, ["reset", "-q", "--hard", repo.base]);
    write(repo.root, "evidence/lama.txt", "isi\n");
    const evidenceLeak = commit(repo.root, "tambah evidence");
    mkdirSync(path.join(repo.root, "luar"), { recursive: true });
    git(repo.root, ["mv", "evidence/lama.txt", "luar/bukti.txt"]);
    const renamed = commit(repo.root, "rename keluar");
    const renamedResult = checkPrHistory({ base: repo.base, head: renamed, cwd: repo.root });
    assert.equal(renamedResult.status, "violations");
    assert.equal(renamedResult.commitsChecked, 2);
    assert.deepEqual(renamedResult.findings, [{ sha: evidenceLeak, roots: ["evidence"] }]);
  } finally {
    cleanup(repo);
  }
});

void test("commit di sisi kedua merge yang hasil akhirnya bersih tetap ditolak tanpa first-parent", () => {
  const repo = createRepo();
  try {
    git(repo.root, ["checkout", "-q", "-b", "sisi"]);
    write(repo.root, "evidence/sisi.txt", "sisi\n");
    const sideCommit = commit(repo.root, "sisi menambah evidence");
    git(repo.root, ["checkout", "-q", "main"]);
    write(repo.root, "app.txt", "ubah utama\n");
    const mainCommit = commit(repo.root, "ubah utama");
    const merge = spawnSync("git", ["merge", "--no-commit", "--no-ff", "sisi"], {
      cwd: repo.root,
      encoding: "utf8",
      env: gitEnv(),
      windowsHide: true,
    });
    assert.equal(merge.status, 0, merge.stderr);
    rmSync(path.join(repo.root, "evidence"), { recursive: true, force: true });
    const mergeCommit = commit(repo.root, "merge tanpa evidence");
    const headTree = git(repo.root, [
      "ls-tree",
      "--name-only",
      mergeCommit,
      "--",
      "plans",
      "evidence",
    ]);
    assert.equal(headTree, "");
    const result = checkPrHistory({ base: repo.base, head: mergeCommit, cwd: repo.root });
    assert.equal(result.status, "violations");
    assert.equal(result.commitsChecked, 3);
    assert.equal(result.violatingCommits, 1);
    assert.deepEqual(result.findings, [{ sha: sideCommit, roots: ["evidence"] }]);
    assert.ok(mainCommit.length === 40);
  } finally {
    cleanup(repo);
  }
});

void test("riwayat lama yang hanya ada di leluhur bersama tidak menggagalkan PR", () => {
  const repo = createRepo();
  try {
    write(repo.root, "plans/lama.txt", "lama\n");
    commit(repo.root, "leluhur memuat plans");
    remove(repo.root, "plans/lama.txt");
    const cleanBase = commit(repo.root, "base sudah menghapus plans");
    write(repo.root, "app.txt", "baru\n");
    const head = commit(repo.root, "ubah aplikasi");
    const result = checkPrHistory({ base: cleanBase, head, cwd: repo.root });
    assert.deepEqual(result, { status: "clean", commitsChecked: 1 });
  } finally {
    cleanup(repo);
  }
});

void test("SHA tidak valid atau hilang menghasilkan diagnosis error", () => {
  const repo = createRepo();
  try {
    const invalid = checkPrHistory({ base: "bukan-sha", head: repo.base, cwd: repo.root });
    assert.equal(invalid.status, "error");
    assert.equal(invalid.code, "invalid-sha");
    assert.equal(invalid.stage, "validate-input");

    const missingHead = checkPrHistory({
      base: repo.base,
      head: "f".repeat(40),
      cwd: repo.root,
    });
    assert.equal(missingHead.status, "error");
    assert.equal(missingHead.code, "missing-commit");
    assert.equal(missingHead.stage, "verify-commit");
    assert.equal(missingHead.detail.includes("fatal"), false);
  } finally {
    cleanup(repo);
  }
});

void test("clone dangkal ditolak dengan error teknis", () => {
  const repo = createRepo();
  const cloneParent = mkdtempSync(path.join(tmpdir(), "ci-history-clone-"));
  try {
    write(repo.root, "app.txt", "kedua\n");
    const head = commit(repo.root, "kedua");
    git(repo.root, ["branch", "base-ref", repo.base]);
    const cloneDir = path.join(cloneParent, "shallow");
    git(cloneParent, ["clone", "-q", "--depth", "1", "--no-local", repo.root, cloneDir]);
    git(cloneDir, ["fetch", "-q", "--depth", "1", "origin", "refs/heads/base-ref"]);
    assert.equal(git(cloneDir, ["rev-parse", "--is-shallow-repository"]), "true");
    const result = checkPrHistory({ base: repo.base, head, cwd: cloneDir });
    assert.equal(result.status, "error");
    assert.equal(result.code, "shallow-repository");
    assert.equal(result.stage, "shallow-check");
    assert.equal(result.detail.includes("fatal"), false);
  } finally {
    rmSync(cloneParent, { recursive: true, force: true });
    cleanup(repo);
  }
});

void test("kegagalan Git dan tidak adanya leluhur bersama menghasilkan kode berbeda", () => {
  const repo = createRepo();
  const notRepo = mkdtempSync(path.join(tmpdir(), "ci-history-nongit-"));
  try {
    const gitFailure = checkPrHistory({
      base: "a".repeat(40),
      head: "b".repeat(40),
      cwd: notRepo,
    });
    assert.equal(gitFailure.status, "error");
    assert.equal(gitFailure.code, "git-failed");
    assert.equal(gitFailure.stage, "verify-commit");
    assert.equal(gitFailure.detail.toLowerCase().includes("fatal"), false);

    git(repo.root, ["checkout", "-q", "--orphan", "yatim"]);
    git(repo.root, ["rm", "-r", "-f", "-q", "."]);
    write(repo.root, "yatim.txt", "yatim\n");
    const orphan = commit(repo.root, "root yatim");
    const noBase = checkPrHistory({ base: repo.base, head: orphan, cwd: repo.root });
    assert.equal(noBase.status, "error");
    assert.equal(noBase.code, "no-merge-base");
    assert.equal(noBase.stage, "merge-base");
  } finally {
    rmSync(notRepo, { recursive: true, force: true });
    cleanup(repo);
  }
});

void test("replace refs ditolak dengan error teknis", () => {
  const repo = createRepo();
  try {
    write(repo.root, "app.txt", "kedua\n");
    const head = commit(repo.root, "kedua");
    git(repo.root, ["replace", head, repo.base]);
    const result = checkPrHistory({ base: repo.base, head, cwd: repo.root });
    assert.equal(result.status, "error");
    assert.equal(result.code, "replace-refs");
    assert.equal(result.stage, "replace-check");
  } finally {
    cleanup(repo);
  }
});

void test("berkas biasa, symlink, dan gitlink bernama plans atau evidence ditolak", () => {
  const fileRepo = createRepo();
  try {
    write(fileRepo.root, "plans", "bukan folder\n");
    const fileCommit = commit(fileRepo.root, "plans berupa berkas");
    const fileResult = checkPrHistory({
      base: fileRepo.base,
      head: fileCommit,
      cwd: fileRepo.root,
    });
    assert.equal(fileResult.status, "violations");
    assert.deepEqual(fileResult.findings, [{ sha: fileCommit, roots: ["plans"] }]);
  } finally {
    cleanup(fileRepo);
  }

  const symlinkRepo = createRepo();
  try {
    const blob = git(symlinkRepo.root, ["hash-object", "-w", "--stdin"], "target/lain\n");
    git(symlinkRepo.root, ["update-index", "--add", "--cacheinfo", `120000,${blob},evidence`]);
    git(symlinkRepo.root, ["commit", "-q", "-m", "symlink evidence"]);
    const symlinkCommit = git(symlinkRepo.root, ["rev-parse", "HEAD"]);
    const symlinkResult = checkPrHistory({
      base: symlinkRepo.base,
      head: symlinkCommit,
      cwd: symlinkRepo.root,
    });
    assert.equal(symlinkResult.status, "violations");
    assert.deepEqual(symlinkResult.findings, [{ sha: symlinkCommit, roots: ["evidence"] }]);
  } finally {
    cleanup(symlinkRepo);
  }

  const gitlinkRepo = createRepo();
  try {
    git(gitlinkRepo.root, [
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${gitlinkRepo.base},plans`,
    ]);
    git(gitlinkRepo.root, ["commit", "-q", "-m", "gitlink plans"]);
    const gitlinkCommit = git(gitlinkRepo.root, ["rev-parse", "HEAD"]);
    const gitlinkResult = checkPrHistory({
      base: gitlinkRepo.base,
      head: gitlinkCommit,
      cwd: gitlinkRepo.root,
    });
    assert.equal(gitlinkResult.status, "violations");
    assert.deepEqual(gitlinkResult.findings, [{ sha: gitlinkCommit, roots: ["plans"] }]);
  } finally {
    cleanup(gitlinkRepo);
  }
});

void test("batas tampilan 20 temuan tetap menghitung seluruh pelanggaran", () => {
  const repo = createRepo();
  try {
    for (let index = 1; index <= 25; index += 1) {
      write(repo.root, `plans/berkas-${String(index)}.txt`, `isi ${String(index)}\n`);
      commit(repo.root, `tambah plans ${String(index)}`);
    }
    const head = git(repo.root, ["rev-parse", "HEAD"]);
    const result = checkPrHistory({ base: repo.base, head, cwd: repo.root });
    assert.equal(result.status, "violations");
    assert.equal(result.commitsChecked, 25);
    assert.equal(result.violatingCommits, 25);
    assert.equal(result.findings.length, 20);
    assert.equal(result.remaining, 5);
    for (const finding of result.findings) {
      assert.match(finding.sha, /^[a-f0-9]{40}$/);
      assert.deepEqual(finding.roots, ["plans"]);
    }
  } finally {
    cleanup(repo);
  }
});

void test("modul memakai GIT_DIR dari environment tanpa bergantung pada cwd", () => {
  const repo = createRepo();
  const emptyDir = mkdtempSync(path.join(tmpdir(), "ci-history-emptydir-"));
  try {
    write(repo.root, "plans/a.txt", "a\n");
    const head = commit(repo.root, "tambah plans");
    const verification = path.join(repo.parent, "verification.git");
    git(repo.parent, ["clone", "-q", "--bare", "--shared", "--", repo.root, verification]);
    const previous = process.env["GIT_DIR"];
    process.env["GIT_DIR"] = verification;
    try {
      const result = checkPrHistory({ base: repo.base, head, cwd: emptyDir });
      assert.equal(result.status, "violations");
      assert.deepEqual(result.findings, [{ sha: head, roots: ["plans"] }]);
    } finally {
      if (previous === undefined) delete process.env["GIT_DIR"];
      else process.env["GIT_DIR"] = previous;
    }
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
    cleanup(repo);
  }
});

void test("CLI memakai kode keluar 0, 1, 2 serta anotasi dan ringkasan yang benar", () => {
  const repo = createRepo();
  const summaryParent = mkdtempSync(path.join(tmpdir(), "ci-history-summary-"));
  try {
    const summaryFile = path.join(summaryParent, "summary.md");
    const clean = (() => {
      write(repo.root, "app.txt", "bersih\n");
      return commit(repo.root, "bersih");
    })();
    const cleanRun = spawnSync(
      process.execPath,
      [checkerPath, repo.base, clean, "--github-summary"],
      {
        cwd: repo.root,
        encoding: "utf8",
        env: gitEnv({ GITHUB_STEP_SUMMARY: summaryFile }),
        windowsHide: true,
      },
    );
    assert.equal(cleanRun.status, 0, cleanRun.stderr);
    assert.match(cleanRun.stdout, /Tidak ada commit yang memuat plans\/ atau evidence\//);
    assert.match(readFileSync(summaryFile, "utf8"), /Commit diperiksa: 1/);

    const violating = (() => {
      write(repo.root, "plans/a.txt", "a\n");
      write(repo.root, "evidence/b.txt", "b\n");
      return commit(repo.root, "keduanya");
    })();
    const withoutSummaryFlag = spawnSync(process.execPath, [checkerPath, repo.base, violating], {
      cwd: repo.root,
      encoding: "utf8",
      env: gitEnv({ GITHUB_STEP_SUMMARY: path.join(summaryParent, "unused.md") }),
      windowsHide: true,
    });
    assert.equal(withoutSummaryFlag.status, 1);
    assert.equal(existsSync(path.join(summaryParent, "unused.md")), false);

    const violationSummary = path.join(summaryParent, "violation.md");
    const violationRun = spawnSync(
      process.execPath,
      [checkerPath, repo.base, violating, "--github-summary"],
      {
        cwd: repo.root,
        encoding: "utf8",
        env: gitEnv({ GITHUB_STEP_SUMMARY: violationSummary }),
        windowsHide: true,
      },
    );
    assert.equal(violationRun.status, 1);
    const expectedAnnotation = violationAnnotation({
      sha: violating,
      roots: ["plans", "evidence"],
    });
    assert.match(
      expectedAnnotation,
      /^PR diblokir\. Commit [a-f0-9]{40} memuat plans\/ dan evidence\/\. /,
    );
    assert.match(expectedAnnotation, /menghapus kedua folder dari semua commit PR/);
    assert.match(expectedAnnotation, /git push --force-with-lease\.$/);
    assert.ok(violationRun.stderr.includes(`::error::${expectedAnnotation}`), violationRun.stderr);
    assert.ok(violationRun.stdout.includes(violating));
    assert.match(violationRun.stdout, /plans\/, evidence\//);
    const writtenSummary = readFileSync(violationSummary, "utf8");
    assert.ok(writtenSummary.includes(violating));
    assert.match(writtenSummary, /Commit melanggar: 1/);

    const errorRun = spawnSync(process.execPath, [checkerPath, "bukan-sha", repo.base], {
      cwd: repo.root,
      encoding: "utf8",
      env: gitEnv(),
      windowsHide: true,
    });
    assert.equal(errorRun.status, 2);
    assert.ok(errorRun.stderr.startsWith("::error::"), errorRun.stderr);
    assert.match(errorRun.stderr, /validate-input \(invalid-sha\)/);
    assert.match(errorRun.stdout, /Pemeriksaan riwayat gagal/);

    const usageRun = spawnSync(process.execPath, [checkerPath, repo.base], {
      cwd: repo.root,
      encoding: "utf8",
      env: gitEnv(),
      windowsHide: true,
    });
    assert.equal(usageRun.status, 2);
    assert.match(usageRun.stderr, /^::error::Pemakaian:/);
  } finally {
    rmSync(summaryParent, { recursive: true, force: true });
    cleanup(repo);
  }
});

void test("anotasi satu folder memakai kalimat yang tepat", () => {
  const message = violationAnnotation({ sha: "a".repeat(40), roots: ["evidence"] });
  assert.match(message, /memuat evidence\/\./);
  assert.match(message, /menghapus folder tersebut dari semua commit PR/);
});
