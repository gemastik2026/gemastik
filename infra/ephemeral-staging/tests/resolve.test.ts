import test from "node:test";
import assert from "node:assert/strict";
import { resolveCandidate } from "../scripts/resolve-candidate.ts";
import {
  CORRELATION,
  REPOSITORY,
  REPOSITORY_ID,
  RUN_ATTEMPT,
  RUN_ID,
  SHA_A,
  cleanupDir,
  commitFile,
  git,
  initRepo,
} from "./helpers.ts";

const identity = {
  repository: REPOSITORY,
  repositoryId: REPOSITORY_ID,
  runId: RUN_ID,
  runAttempt: RUN_ATTEMPT,
  correlationId: CORRELATION,
};

interface SeededRepo {
  dir: string;
  main: string;
  staging: string;
  feature: string;
}

function seededRepo(): SeededRepo {
  const dir = initRepo();
  const main = commitFile(dir, "a.txt", "satu\n");
  git(["checkout", "-q", "-b", "staging"], dir);
  const staging = commitFile(dir, "b.txt", "dua\n");
  git(["branch", "-q", "feature", staging], dir);
  git(["checkout", "-q", "feature"], dir);
  const feature = commitFile(dir, "c.txt", "tiga\n");
  return { dir, main, staging, feature };
}

void test("resolveCandidate menolak SHA tidak valid, repo asing, dan identitas tidak lengkap", () => {
  const repo = seededRepo();
  try {
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          mainSha: "abc",
          stagingSha: repo.staging,
          promotion: "true",
          manual: "false",
        }),
      /SHA commit penuh/,
    );
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          repository: "evil/repo",
          mainSha: repo.main,
          stagingSha: repo.staging,
          promotion: "true",
          manual: "false",
        }),
      /profil/,
    );
    assert.throws(
      () =>
        resolveCandidate({
          repoDir: repo.dir,
          mainSha: repo.main,
          stagingSha: repo.staging,
          promotion: "true",
          manual: "false",
        }),
      /repository/,
    );
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          mainSha: repo.main,
          stagingSha: repo.staging,
          promotion: "true",
          manual: "false",
          correlationId: "bad id with spaces",
        }),
      /correlation_id/,
    );
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          mainSha: repo.main,
          stagingSha: repo.staging,
          promotion: "true",
          manual: "false",
          correlationId: "salah-korelasi",
        }),
      /tidak cocok/,
    );
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate menghentikan no-op saat main sama dengan staging", () => {
  const repo = seededRepo();
  try {
    const result = resolveCandidate({
      ...identity,
      repoDir: repo.dir,
      mainSha: repo.main,
      stagingSha: repo.main,
      promotion: "true",
      manual: "false",
    });
    assert.equal(result.shouldRun, false);
    assert.equal(result.reason, "no-changes");
    assert.equal(result.promotionEnabled, false);
    assert.equal(result.kind, "run-manifest");
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate mengizinkan uji cache manual SHA sama tanpa promosi", () => {
  const repo = seededRepo();
  try {
    const result = resolveCandidate({
      ...identity,
      repoDir: repo.dir,
      mainSha: repo.main,
      stagingSha: repo.main,
      promotion: "false",
      manual: "true",
      mode: "cold",
    });
    assert.equal(result.shouldRun, true);
    assert.equal(result.testOnly, true);
    assert.equal(result.promotionEnabled, false);
    assert.equal(result.mode, "cold");
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate menolak promosi pada mode cold", () => {
  const repo = seededRepo();
  try {
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          mainSha: repo.main,
          stagingSha: repo.staging,
          promotion: "true",
          manual: "true",
          mode: "cold",
        }),
      /Mode cold/,
    );
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate menerima staging keturunan main dan menurunkan correlation", () => {
  const repo = seededRepo();
  try {
    const result = resolveCandidate({
      ...identity,
      repoDir: repo.dir,
      mainSha: repo.main,
      stagingSha: repo.staging,
      promotion: "true",
      manual: "false",
    });
    assert.equal(result.shouldRun, true);
    assert.equal(result.mainSha, repo.main);
    assert.equal(result.candidateSha, repo.staging);
    assert.equal(result.m, repo.main);
    assert.equal(result.s, repo.staging);
    assert.equal(result.promotionEnabled, true);
    assert.equal(result.correlationId, CORRELATION);
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate menolak riwayat menyimpang", () => {
  const repo = seededRepo();
  try {
    git(["checkout", "-q", "--orphan", "divergent"], repo.dir);
    git(["rm", "-q", "-rf", "."], repo.dir);
    const divergent = commitFile(repo.dir, "d.txt", "empat\n");
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          mainSha: repo.main,
          stagingSha: divergent,
          promotion: "true",
          manual: "false",
        }),
      /Riwayat main_sha.*menyimpang/s,
    );
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate menolak override kandidat yang meminta promosi", () => {
  const repo = seededRepo();
  try {
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          mainSha: repo.main,
          stagingSha: repo.staging,
          candidateSha: repo.feature,
          promotion: "true",
          manual: "true",
        }),
      /menonaktifkan promosi/,
    );
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate mengizinkan override leluhur staging tanpa promosi", () => {
  const repo = seededRepo();
  try {
    const result = resolveCandidate({
      ...identity,
      repoDir: repo.dir,
      mainSha: repo.main,
      stagingSha: repo.staging,
      candidateSha: repo.main,
      promotion: "false",
      manual: "true",
    });
    assert.equal(result.shouldRun, true);
    assert.equal(result.candidateSha, repo.main);
    assert.equal(result.testOnly, true);
    assert.equal(result.promotionEnabled, false);
  } finally {
    cleanupDir(repo.dir);
  }
});

void test("resolveCandidate menolak objek commit yang tidak ada", () => {
  const repo = seededRepo();
  try {
    assert.throws(
      () =>
        resolveCandidate({
          ...identity,
          repoDir: repo.dir,
          mainSha: SHA_A,
          stagingSha: repo.staging,
          promotion: "true",
          manual: "false",
        }),
      /tidak ditemukan/,
    );
  } finally {
    cleanupDir(repo.dir);
  }
});
