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
} from "./test-inventory.ts";

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const root = process.cwd();

type Kind = "unit" | "integration";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return isUnknownArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

interface Selection {
  suites: { unit: string[]; integration: string[] };
}

interface ParsedOptions {
  kind: Kind;
  all: boolean;
  selectionFile: string | null;
}

interface PackageInfo {
  name: string;
  scripts: Record<string, unknown>;
}

interface RunSummary {
  label: string;
  durationMs: number;
  testFiles: number;
  tests: number;
  skipped: number;
  duplicates: number;
  status: "passed" | "failed";
}

function outputText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function statusText(value: unknown): string {
  if (value === undefined || value === null) return "unknown";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "unknown";
}

function failureCode(status: unknown, error: unknown): string {
  if (status !== undefined && status !== null) return statusText(status);
  if (error instanceof Error) return statusText(error.message);
  return statusText(error);
}

function npmInvocation(args: string[]): { command: string; args: string[] } {
  if (process.platform === "win32") {
    const candidates: Array<string | undefined> = [
      process.env["npm_execpath"],
      path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    ];
    const npmCli = candidates.find(
      (candidate): candidate is string =>
        typeof candidate === "string" && candidate.endsWith(".js") && existsSync(candidate),
    );
    if (npmCli) return { command: process.execPath, args: [npmCli, ...args] };
  }
  return { command: NPM, args };
}

function manifest(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""),
  );
  return isRecord(parsed) ? parsed : {};
}

function normalizeSelection(raw: unknown): Selection | null {
  if (raw === null || raw === undefined) return null;
  const record = isRecord(raw) ? raw : {};
  const suitesRaw = isRecord(record["suites"]) ? record["suites"] : {};
  return {
    suites: {
      unit: stringArray(suitesRaw["unit"]),
      integration: stringArray(suitesRaw["integration"]),
    },
  };
}

function loadSelection(options: ParsedOptions): Selection | null {
  if (options.selectionFile) {
    const parsed: unknown = JSON.parse(readFileSync(options.selectionFile, "utf8"));
    return normalizeSelection(parsed);
  }
  const envSelection = process.env["CI_SELECTION"];
  if (envSelection) {
    const parsed: unknown = JSON.parse(envSelection);
    return normalizeSelection(parsed);
  }
  return null;
}

function parseArgs(argv: string[]): ParsedOptions {
  let kind: string | undefined = "unit";
  let all = false;
  let selectionFile: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--kind") kind = argv[++index];
    else if (arg === "--all") all = true;
    else if (arg === "--selection") selectionFile = argv[++index] ?? null;
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  if (kind !== "unit" && kind !== "integration") {
    throw new Error("--kind harus unit atau integration");
  }
  return { kind, all, selectionFile };
}

function suiteScript(suite: string, kind: Kind): string {
  if (suite.includes("reference-fixtures")) return "test:integration";
  return kind === "unit" ? "test:unit" : "test:integration";
}

function writeGitHubSummary(kind: string, summaries: RunSummary[]): void {
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (!summaryFile) return;
  const lines = [
    `## Tes ${kind}`,
    "",
    "| Pekerjaan | Status | Waktu | File | Tes lulus | Terlewat | Duplikat |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ...summaries.map(
      (summary) =>
        `| ${summary.label} | ${summary.status} | ${String(summary.durationMs)} ms | ${String(summary.testFiles)} | ${String(summary.tests)} | ${String(summary.skipped)} | ${String(summary.duplicates)} |`,
    ),
    "",
  ];
  void import("node:fs").then((fs) => {
    fs.appendFileSync(summaryFile, lines.join("\n"));
  });
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const rootManifest = manifest();
  const packages = new Map<string, PackageInfo>();
  for (const workspace of stringArray(rootManifest["workspaces"])) {
    const pkgPath = path.join(root, workspace, "package.json");
    if (!existsSync(pkgPath)) continue;
    const pkgRaw: unknown = JSON.parse(readFileSync(pkgPath, "utf8").replace(/^\uFEFF/, ""));
    const pkg = isRecord(pkgRaw) ? pkgRaw : {};
    const scriptsRaw = pkg["scripts"];
    packages.set(workspace, {
      name: typeof pkg["name"] === "string" ? pkg["name"] : "",
      scripts: isRecord(scriptsRaw) ? scriptsRaw : {},
    });
  }
  const runs: Array<{ workspace: string; script: string; label: string }> = [];
  const failures: string[] = [];
  if (options.all) {
    for (const [workspace, pkg] of packages) {
      const script = options.kind === "unit" ? "test:unit" : "test:integration";
      if (!pkg.scripts[script]) continue;
      runs.push({ workspace, script, label: `${workspace} ${script}` });
    }
  } else {
    const selection = loadSelection(options);
    if (!selection) throw new Error("CI_SELECTION atau --selection wajib tersedia");
    const suites = selection.suites[options.kind];
    const seen = new Set<string>();
    for (const suite of suites) {
      const workspace = suite.split(":")[0] ?? "";
      if (workspace === "systems/ai-plane") continue;
      const pkg = packages.get(workspace);
      if (!pkg) {
        failures.push(`Workspace tidak dikenal pada suite: ${suite}`);
        continue;
      }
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
  const summaries: RunSummary[] = [];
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
      const pkg = packages.get(run.workspace);
      if (!pkg) {
        failures.push(`Workspace tidak dikenal: ${run.workspace}`);
        continue;
      }
      const invocation = npmInvocation([
        "run",
        run.script,
        "--workspace",
        pkg.name,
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
      const output = `${outputText(result.stdout)}\n${outputText(result.stderr)}`;
      process.stdout.write(output);
      const validation = validateVitestReportFile(reportFile, expected, root);
      const passed = result.status === 0 && validation.ok;
      const summary: RunSummary = {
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
        `[ci] ${summary.label}: ${summary.status}, ${String(summary.durationMs)} ms, ${String(summary.testFiles)} file tes, ${String(summary.tests)} tes lulus, ${String(summary.skipped)} terlewat, ${String(summary.duplicates)} duplikat`,
      );
      if (result.status !== 0) {
        failures.push(`${run.label} gagal dengan kode ${failureCode(result.status, result.error)}`);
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
