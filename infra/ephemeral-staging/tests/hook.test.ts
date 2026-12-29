import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupDir, commitFile, git, initRepo, tempDir } from "./helpers.ts";

const hookDir = fileURLToPath(new URL("../hooks", import.meta.url));

interface PromotionFixture {
  root: string;
  remote: string;
  local: string;
  first: string;
  second: string;
}

function setupPromotionFixture(): PromotionFixture {
  const root = tempDir("gemastik-hook-");
  const remote = join(root, "remote.git");
  mkdirSync(remote);
  git(["init", "-q", "--bare", remote], root);
  const local = initRepo();
  const first = commitFile(local, "a.txt", "satu\n");
  git(["remote", "add", "origin", remote], local);
  git(["push", "-q", "origin", `${first}:refs/heads/main`], local);
  const second = commitFile(local, "b.txt", "dua\n");
  chmodSync(join(hookDir, "pre-push"), 0o755);
  return { root, remote, local, first, second };
}

function pushWithHook(
  fixture: PromotionFixture,
  refspec: string,
  env: NodeJS.ProcessEnv,
): SpawnSyncReturns<string> {
  return spawnSync(
    "git",
    [
      "-C",
      fixture.local,
      "-c",
      `core.hooksPath=${hookDir}`,
      "push",
      "--no-follow-tags",
      "origin",
      refspec,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PROMOTION_REMOTE: "origin",
        ...env,
      },
    },
  );
}

void test("hook pre-push menerima fast-forward S:refs/heads/main saat lama M dan baru S", () => {
  const fixture = setupPromotionFixture();
  try {
    const result = pushWithHook(fixture, `${fixture.second}:refs/heads/main`, {
      PROMOTION_EXPECTED_OLD_SHA: fixture.first,
      PROMOTION_EXPECTED_NEW_SHA: fixture.second,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(["rev-parse", "refs/heads/main"], fixture.remote), fixture.second);
  } finally {
    cleanupDir(fixture.root);
    cleanupDir(fixture.local);
  }
});

void test("hook pre-push menolak SHA lama, SHA baru, ref, dan remote yang salah", () => {
  const fixture = setupPromotionFixture();
  try {
    const wrongOld = pushWithHook(fixture, `${fixture.second}:refs/heads/main`, {
      PROMOTION_EXPECTED_OLD_SHA: "f".repeat(40),
      PROMOTION_EXPECTED_NEW_SHA: fixture.second,
    });
    assert.notEqual(wrongOld.status, 0);
    assert.equal(git(["rev-parse", "refs/heads/main"], fixture.remote), fixture.first);
    const wrongNew = pushWithHook(fixture, `${fixture.second}:refs/heads/main`, {
      PROMOTION_EXPECTED_OLD_SHA: fixture.first,
      PROMOTION_EXPECTED_NEW_SHA: "e".repeat(40),
    });
    assert.notEqual(wrongNew.status, 0);
    const wrongRef = pushWithHook(fixture, `${fixture.second}:refs/heads/feature`, {
      PROMOTION_EXPECTED_OLD_SHA: fixture.first,
      PROMOTION_EXPECTED_NEW_SHA: fixture.second,
    });
    assert.notEqual(wrongRef.status, 0);
    const wrongRemote = pushWithHook(fixture, `${fixture.second}:refs/heads/main`, {
      PROMOTION_REMOTE: "other",
      PROMOTION_EXPECTED_OLD_SHA: fixture.first,
      PROMOTION_EXPECTED_NEW_SHA: fixture.second,
    });
    assert.notEqual(wrongRemote.status, 0);
    assert.equal(git(["rev-parse", "refs/heads/main"], fixture.remote), fixture.first);
  } finally {
    cleanupDir(fixture.root);
    cleanupDir(fixture.local);
  }
});
