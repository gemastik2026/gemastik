import { isProtectedQualityInput } from "./quality-protected-paths.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { ESLint } from "eslint";
import ts from "typescript";

const base = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(base)) throw Error("Expected trusted base commit SHA");
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const list = (...args) =>
  git(...args)
    .split("\0")
    .filter(Boolean);

const files = list("ls-tree", "-rz", "--name-only", base);
const changes = new Set([
  ...list("diff", "--no-renames", "--name-only", "-z", base, "--"),
  ...list("ls-files", "--others", "--exclude-standard", "-z"),
]);
for (const file of changes) {
  if (isProtectedQualityInput(file)) {
    console.error("Protected quality input changed", file);
    process.exitCode = 1;
  }
}
if (process.exitCode) process.exit(process.exitCode);
const reference = mkdtempSync(join(tmpdir(), "quality-reference-"));
function manifest(root) {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8").trimStart());
}
async function effective(root, workspace) {
  const cwd = resolve(root, workspace);
  const eslint = new ESLint({ cwd });
  const entries = {};
  for (const file of [
    "src/main.ts",
    "src/view.tsx",
    "scripts/build.mjs",
    "src/main.test.ts",
    "tests/main.ts",
    "tests/fixtures/demo.ts",
    "dist/main.ts",
  ]) {
    const config = await eslint.calculateConfigForFile(file);
    if (!config) {
      entries[file] = null;
      continue;
    }
    if (!config.linterOptions.noInlineConfig)
      throw Error(workspace + " allows inline ESLint configuration");
    entries[file] = { rules: config.rules, linterOptions: config.linterOptions };
  }
  if (
    !entries["src/main.ts"] ||
    !entries["src/main.test.ts"] ||
    !manifest(cwd).scripts.lint.includes("--max-warnings 0")
  )
    throw Error("Missing lint coverage in " + workspace);
  const typing = {};
  for (const file of files.filter(
    (f) => f.startsWith(workspace + "/") && /\/tsconfig[^/]*\.json$/.test(f),
  )) {
    const path = resolve(root, file);
    const parsed = ts.getParsedCommandLineOfConfigFile(
      path,
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic() {
          throw Error(file);
        },
      },
    );
    typing[file] = JSON.parse(
      JSON.stringify(parsed.options).replaceAll(root.replaceAll("\\", "/"), "<root>"),
    );
  }
  return { entries, typing };
}
try {
  for (const file of files.filter((f) =>
    /(^|\/)(package\.json|tsconfig[^/]*\.json|eslint\.config\.[cm]?js)$/.test(f),
  )) {
    const path = resolve(reference, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, git("show", base + ":" + file));
  }
  symlinkSync(resolve("node_modules"), join(reference, "node_modules"), "junction");
  for (const workspace of manifest(reference).workspaces) {
    const before = await effective(reference, workspace);
    const after = await effective(process.cwd(), workspace);
    if (!isDeepStrictEqual(before, after)) throw Error("Effective config changed in " + workspace);
    console.log(workspace, "ESLint and TypeScript match trusted base");
  }
} finally {
  rmSync(reference, { recursive: true, force: true });
}
