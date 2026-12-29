import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  isRecord,
  optionalArg,
  parseArgs,
  requireArg,
  requireBoolean,
} from "../scripts/lib/contracts.ts";
import {
  CORRELATION,
  REPOSITORY,
  REPOSITORY_ID,
  RUN_ATTEMPT,
  RUN_ID,
  cleanupDir,
  commitFile,
  initRepo,
} from "./helpers.ts";

const resolveScript = fileURLToPath(new URL("../scripts/resolve-candidate.ts", import.meta.url));

void test("parseArgs membedakan string bernilai true dari flag tanpa nilai", () => {
  const args = parseArgs(["--manual", "true", "--promotion", "false", "--revoke"]);
  assert.equal(requireArg(args, "manual"), "true");
  assert.equal(requireArg(args, "promotion"), "false");
  assert.equal(optionalArg(args, "revoke"), "true");
  assert.equal(requireBoolean(optionalArg(args, "revoke"), "revoke"), true);
  assert.equal(optionalArg(args, "token-env"), undefined);
  assert.throws(() => requireArg(args, "revoke"), /Argumen --revoke wajib diisi/);
  assert.throws(() => requireArg(args, "absent"), /Argumen --absent wajib diisi/);
  assert.throws(() => parseArgs(["--manual", "true", "--manual", "false"]), /Argumen ganda/);
});

void test("parseArgs menerima alias snake_case dan kebab-case", () => {
  const args = parseArgs(["--candidate_sha", "abc", "--run-id", "10"]);
  assert.equal(requireArg(args, "candidate-sha"), "abc");
  assert.equal(requireArg(args, "run_id"), "10");
});

void test("CLI resolve-candidate menerima --manual true dan --promotion false pada SHA sama", () => {
  const repo = initRepo();
  try {
    const main = commitFile(repo, "a.txt", "satu\n");
    const result = spawnSync(
      process.execPath,
      [
        resolveScript,
        "--repo-dir",
        repo,
        "--repository",
        REPOSITORY,
        "--repository-id",
        String(REPOSITORY_ID),
        "--run-id",
        String(RUN_ID),
        "--run-attempt",
        String(RUN_ATTEMPT),
        "--main-sha",
        main,
        "--staging-sha",
        main,
        "--mode",
        "warm",
        "--promotion",
        "false",
        "--manual",
        "true",
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const output: unknown = JSON.parse(result.stdout);
    assert.ok(isRecord(output));
    assert.equal(output["shouldRun"], true);
    assert.equal(output["promotionEnabled"], false);
    assert.equal(output["testOnly"], true);
    assert.equal(output["reason"], "manual-cache-test-no-promotion");
    assert.equal(output["correlationId"], CORRELATION);
    assert.equal(output["repositoryId"], REPOSITORY_ID);
  } finally {
    cleanupDir(repo);
  }
});
