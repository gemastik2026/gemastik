import { ESLint } from "eslint";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

for (const workspace of JSON.parse(readFileSync("package.json", "utf8")).workspaces) {
  const eslint = new ESLint({ cwd: resolve(workspace) });
  const [result] = await eslint.lintText("/* eslint-disable no-undef */\nundeclared();", {
    filePath: "probe.mjs",
  });
  assert.ok(
    result.messages.some((m) => m.ruleId === "no-undef" && m.severity === 2),
    workspace,
  );
  console.log(workspace, "no-undef enforced");
}
function check(command, args, input, rule) {
  const result = spawnSync(command, args, { encoding: "utf8", input });
  assert.equal(result.status, 1, result.stderr);
  assert.ok((result.stdout + result.stderr).includes(rule), result.stdout + result.stderr);
  console.log(command, rule, "enforced");
}
check("ruff", ["check", "--ignore-noqa", "-"], "x=1\nimport os  # noqa: E402\n", "E402");
check("sqlfluff", ["lint", "--disable-noqa", "-"], "select 1 != 2, 3 <> 4; -- noqa\n", "CV01");
check(
  process.env.HADOLINT ?? "hadolint",
  ["--disable-ignore-pragma", "-"],
  "# hadolint ignore=DL3007\nFROM alpine:latest\n",
  "DL3007",
);
