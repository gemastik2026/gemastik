import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  collectSuiteTests,
  collectTestInventory,
  validateVitestReportFile,
} from "./test-inventory.mjs";

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const root = process.cwd();

function npmInvocation(args) {
  if (process.platform === "win32") {
    const candidates = [
      process.env.npm_execpath,
      path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    ];
    const npmCli = candidates.find(
      (candidate) =>
        typeof candidate === "string" && candidate.endsWith(".js") && existsSync(candidate),
    );
    if (npmCli) return { command: process.execPath, args: [npmCli, ...args] };
  }
  return { command: NPM, args };
}

function manifest() {
  return JSON.parse(readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""));
}

function loadSelection(options) {
  if (options.selectionFile) {
    return JSON.parse(readFileSync(options.selectionFile, "utf8"));
  }
  if (process.env.CI_SELECTION) {
    return JSON.parse(process.env.CI_SELECTION);
  }
  return null;
}

function parseArgs(argv) {
  const options = { kind: "unit", all: false, selectionFile: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--kind") options.kind = argv[++index];
    else if (arg === "--all") options.all = true;
    else if (arg === "--selection") options.selectionFile = argv[++index];
    else throw new Error(`Argumen tidak dikenal: ${arg}`);
  }
  if (!["unit", "integration"].includes(options.kind)) {
    throw new Error("--kind harus unit atau integration");
  }
  return options;
}

function suiteScript(suite, kind) {
  if (suite.includes("reference-fixtures")) return "test:integration";
  return kind === "unit" ? "test:unit" : "test:integration";
}

function writeGitHubSummary(kind, summaries) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const lines = [
    `## Tes ${kind}`,
    "",
    "| Pekerjaan | Status | Waktu | File | Tes lulus | Terlewat | Duplikat |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ...summaries.map(
      (summary) =>
        `| ${summary.label} | ${summary.status} | ${summary.durationMs} ms | ${summary.testFiles} | ${summary.tests} | ${summary.skipped} | ${summary.duplicates} |`,
    ),
    "",
  ];
  import("node:fs").then((fs) =>
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n")),
  );
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const rootManifest = manifest();
  const packages = new Map();
  for (const workspace of rootManifest.workspaces ?? []) {
    const pkgPath = path.join(root, workspace, "package.json");
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8").replace(/^\uFEFF/, ""));
    packages.set(workspace, { name: pkg.name, scripts: pkg.scripts ?? {} });
  }
  const runs = [];
  const failures = [];
  if (options.all) {
    for (const [workspace, pkg] of packages) {
      const script = options.kind === "unit" ? "test:unit" : "test:integration";
      if (!pkg.scripts[script]) continue;
      runs.push({ workspace, script, label: `${workspace} ${script}` });
    }
  } else {
    const selection = loadSelection(options);
    if (!selection) throw new Error("CI_SELECTION atau --selection wajib tersedia");
    const suites = selection.suites?.[options.kind] ?? [];
    const seen = new Set();
    for (const suite of suites) {
      const workspace = suite.split(":")[0];
      if (workspace === "systems/ai-plane") continue;
      if (!packages.has(workspace)) {
        failures.push(`Workspace tidak dikenal pada suite: ${suite}`);
        continue;
      }
      const pkg = packages.get(workspace);
      const script = suiteScript(suite, options.kind);
      const key = `${workspace}:${script}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!pkg.scripts[script]) {
        failures.push(`Suite wajib ${suite} tidak memiliki skrip ${script} di ${workspace}`);
        continue;
      }
      runs.push({ workspace, script, label: `${workspace} ${script}` });
    }
    if (suites.length > 0 && runs.length === 0 && failures.length === 0) {
      failures.push(`Suite ${options.kind} wajib kosong atau tidak dapat dijalankan`);
    }
  }
  if (!runs.length) failures.push("Tidak ada suite yang dijalankan");
  const summaries = [];
  const inventory = collectTestInventory(root, "WORKTREE");
  const tempDir = mkdtempSync(path.join(tmpdir(), "ci-test-report-"));
  try {
    let reportIndex = 0;
    for (const run of runs) {
      const expected = collectSuiteTests(root, run.workspace, run.script, "WORKTREE", inventory);
      if (expected.files.length === 0) {
        failures.push(`Suite wajib kosong: ${run.label} tidak memiliki file tes pada cakupan`);
        summaries.push({
          label: run.label,
          durationMs: 0,
          testFiles: 0,
          tests: 0,
          skipped: 0,
          duplicates: 0,
          status: "failed",
        });
        continue;
      }
      const reportFile = path.join(tempDir, `report-${String(reportIndex)}.json`);
      reportIndex += 1;
      const started = Date.now();
      const invocation = npmInvocation([
        "run",
        run.script,
        "--workspace",
        packages.get(run.workspace).name,
        "--",
        "--reporter=default",
        "--reporter=json",
        `--outputFile=${reportFile}`,
      ]);
      const result = spawnSync(invocation.command, invocation.args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 128 * 1024 * 1024,
        env: process.env,
        shell: false,
      });
      const durationMs = Date.now() - started;
      const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
      process.stdout.write(output);
      const validation = validateVitestReportFile(reportFile, expected, root);
      const passed = result.status === 0 && validation.ok;
      const summary = {
        label: run.label,
        durationMs,
        testFiles: validation.summary.files > 0 ? validation.summary.files : expected.files.length,
        tests: validation.summary.passed,
        skipped: validation.summary.skipped,
        duplicates: validation.duplicates.length,
        status: passed ? "passed" : "failed",
      };
      summaries.push(summary);
      console.log(
        `[ci] ${summary.label}: ${summary.status}, ${summary.durationMs} ms, ${summary.testFiles} file tes, ${summary.tests} tes lulus, ${summary.skipped} terlewat, ${summary.duplicates} duplikat`,
      );
      if (result.status !== 0) {
        failures.push(
          `${run.label} gagal dengan kode ${String(result.status ?? result.error?.message ?? "unknown")}`,
        );
      }
      if (!validation.ok) {
        for (const violation of validation.violations) {
          failures.push(`${run.label}: ${violation}`);
        }
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  writeGitHubSummary(options.kind, summaries);
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
