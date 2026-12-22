import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

const strictPath = path.join(import.meta.dirname, "ci", "strict.mjs");

function invoke(source) {
  return spawnSync(process.execPath, [strictPath, process.execPath, "-e", source], {
    encoding: "utf8",
  });
}

function writeSource(output, stream) {
  const target = stream === "stderr" ? "process.stderr" : "process.stdout";
  return `${target}.write(${JSON.stringify(output)});`;
}

const warningCases = [
  ["npm warn deprecated", "npm warn deprecated legacy-package@1.0.0: use replacement\n"],
  ["npm ERR!", "npm ERR! code E404\n"],
  ["pip WARNING:", "WARNING: pip package is deprecated\n"],
  ["Python DeprecationWarning", "legacy.py:7: DeprecationWarning: old API\n"],
  ["node warning", "(node:1234) Warning: experimental feature\n"],
];

for (const [name, output] of warningCases) {
  for (const stream of ["stdout", "stderr"]) {
    test(`rejects warning on ${stream} for ${name}`, () => {
      const result = invoke(writeSource(output, stream));
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    });
  }
}

test("clean progress passes", () => {
  const source = [
    writeSource("downloading 25%\ndownloading 100%\n", "stdout"),
    writeSource("collected 42 items\n", "stderr"),
  ].join("");
  const result = invoke(source);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("child exit code 7 is preserved", () => {
  const clean = invoke("process.stdout.write('failure\\n'); process.exitCode = 7;");
  assert.equal(clean.status, 7, `${clean.stdout}\n${clean.stderr}`);
  const warned = invoke("process.stderr.write('npm ERR! failure\\n'); process.exitCode = 7;");
  assert.equal(warned.status, 7, `${warned.stdout}\n${warned.stderr}`);
});

for (const stream of ["stdout", "stderr"]) {
  test(`multiline warning on ${stream} fails`, () => {
    const output = "step 1\nstep 2\nnpm warn deprecated legacy-package@1.0.0: old\nstep 3\n";
    const result = invoke(writeSource(output, stream));
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  });
}

const ansiCases = [
  ["npm ERR!", "npm \u001b[31mERR!\u001b[0m failed\n"],
  ["pip WARNING:", "\u001b[33mWARNING\u001b[0m: pip package is deprecated\n"],
];

for (const [name, output] of ansiCases) {
  for (const stream of ["stdout", "stderr"]) {
    test(`rejects ANSI warning on ${stream} for ${name}`, () => {
      const result = invoke(writeSource(output, stream));
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    });
  }
}
