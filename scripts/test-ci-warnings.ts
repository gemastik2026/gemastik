import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { EXPECTED_TOOL_VERSIONS } from "./ci/policy-requirements.ts";

const strictPath = path.join(import.meta.dirname, "ci", "strict.ts");
const lockfileSchema = z.object({
  packages: z.record(
    z.string(),
    z
      .object({
        version: z.string().optional(),
        deprecated: z.unknown().optional(),
      })
      .loose(),
  ),
});
const lockfile = lockfileSchema.parse(
  JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "package-lock.json"), "utf8")),
);
const eslintVersion = EXPECTED_TOOL_VERSIONS.eslint;
const eslintLock = lockfile.packages["node_modules/eslint"] ?? {};
const deprecatedDetail =
  "This version is no longer supported. Please see https://eslint.org/version-support for other options.";
const eslintDeprecation = `npm warn deprecated eslint@${eslintVersion}: ${deprecatedDetail}`;

function invoke(source: string) {
  return spawnSync(process.execPath, [strictPath, process.execPath, "-e", source], {
    encoding: "utf8",
  });
}

function invokeNpm(args: string[], output: string, stream = "stderr") {
  const directory = mkdtempSync(path.join(tmpdir(), "gemastik-strict-"));
  const target = stream === "stderr" ? "process.stderr" : "process.stdout";
  const source = `${target}.write(${JSON.stringify(output)});`;
  try {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (process.platform === "win32") {
      const npmCli = path.join(directory, "npm-cli.js");
      writeFileSync(npmCli, source);
      env["npm_execpath"] = npmCli;
    } else {
      const npmCli = path.join(directory, "npm");
      writeFileSync(npmCli, `#!/usr/bin/env node\n${source}`);
      chmodSync(npmCli, 0o755);
      env["PATH"] = `${directory}${path.delimiter}${env["PATH"] ?? ""}`;
    }
    return spawnSync(process.execPath, [strictPath, "npm", ...args], {
      encoding: "utf8",
      env,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function writeSource(output: string, stream: string): string {
  const target = stream === "stderr" ? "process.stderr" : "process.stdout";
  return `${target}.write(${JSON.stringify(output)});`;
}

void test("pinned ESLint lock entry has no deprecated metadata", () => {
  assert.equal(eslintLock.version, eslintVersion);
  assert.equal(eslintLock.deprecated, undefined);
});

for (const stream of ["stdout", "stderr"]) {
  void test(`rejects exact pinned ESLint deprecation on ${stream} during npm ci`, () => {
    assert.equal(eslintLock.version, eslintVersion);
    const result = invokeNpm(
      ["ci", "--strict-peer-deps", "--engine-strict", "--foreground-scripts", "--include=optional"],
      `${eslintDeprecation}\n`,
      stream,
    );
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  });
}

void test("rejects pinned ESLint deprecation outside npm ci", () => {
  const result = invoke(writeSource(`${eslintDeprecation}\n`, "stderr"));
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
});

for (const args of [["install"], ["run", "ci"]]) {
  void test(`rejects pinned ESLint deprecation for npm ${args.join(" ")}`, () => {
    const result = invokeNpm(args, `${eslintDeprecation}\n`);
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  });
}

const rejectedPinnedCases: Array<[string, string]> = [
  [
    "another expected tool",
    `npm warn deprecated prettier@${EXPECTED_TOOL_VERSIONS.prettier}: ${deprecatedDetail}\n`,
  ],
  [
    "another tool version",
    `npm warn deprecated eslint@${EXPECTED_TOOL_VERSIONS.prettier}: ${deprecatedDetail}\n`,
  ],
  ["a different deprecation message", `npm warn deprecated eslint@${eslintVersion}: old\n`],
  ["extra trailing text", `${eslintDeprecation} extra\n`],
];

for (const [name, output] of rejectedPinnedCases) {
  void test(`rejects ESLint deprecation with ${name} during npm ci`, () => {
    const result = invokeNpm(["ci"], output);
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  });
}

const warningCases: Array<[string, string]> = [
  ["npm warn deprecated", "npm warn deprecated legacy-package@1.0.0: use replacement\n"],
  ["npm ERR!", "npm ERR! code E404\n"],
  ["pip WARNING:", "WARNING: pip package is deprecated\n"],
  ["pip DEPRECATION:", "DEPRECATION: legacy package metadata\n"],
  ["Python DeprecationWarning", "legacy.py:7: DeprecationWarning: old API\n"],
  ["node warning", "(node:1234) Warning: experimental feature\n"],
];

for (const [name, output] of warningCases) {
  for (const stream of ["stdout", "stderr"]) {
    void test(`rejects warning on ${stream} for ${name}`, () => {
      const result = invoke(writeSource(output, stream));
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    });
  }
}

void test("clean progress passes", () => {
  const source = [
    writeSource("downloading 25%\ndownloading 100%\n", "stdout"),
    writeSource("collected 42 items\n", "stderr"),
  ].join("");
  const result = invoke(source);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

void test("child exit code 7 is preserved", () => {
  const clean = invoke("process.stdout.write('failure\\n'); process.exitCode = 7;");
  assert.equal(clean.status, 7, `${clean.stdout}\n${clean.stderr}`);
  const warned = invoke("process.stderr.write('npm ERR! failure\\n'); process.exitCode = 7;");
  assert.equal(warned.status, 7, `${warned.stdout}\n${warned.stderr}`);
});

for (const stream of ["stdout", "stderr"]) {
  void test(`multiline warning on ${stream} fails`, () => {
    const output = "step 1\nstep 2\nnpm warn deprecated legacy-package@1.0.0: old\nstep 3\n";
    const result = invoke(writeSource(output, stream));
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  });
}

const ansiCases: Array<[string, string]> = [
  ["npm ERR!", "npm \u001b[31mERR!\u001b[0m failed\n"],
  ["pip WARNING:", "\u001b[33mWARNING\u001b[0m: pip package is deprecated\n"],
];

for (const [name, output] of ansiCases) {
  for (const stream of ["stdout", "stderr"]) {
    void test(`rejects ANSI warning on ${stream} for ${name}`, () => {
      const result = invoke(writeSource(output, stream));
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    });
  }
}
