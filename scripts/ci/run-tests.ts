import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { collectSuiteTests, collectTestInventory, validateVitestReport } from "./test-inventory.ts";
import { vitestConsolePayloadViolations } from "./vitest-console-reporter.ts";
import { runVitestStreaming, sanitizeDiagnosticLine } from "./vitest-stream.ts";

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

async function main(): Promise<void> {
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
  const inventory = collectTestInventory(root, "WORKTREE");
  const reporterPath = fileURLToPath(new URL("./vitest-console-reporter.ts", import.meta.url));
  for (const run of runs) {
    const expected = collectSuiteTests(root, run.workspace, run.script, "WORKTREE", inventory);
    if (expected.files.length === 0) {
      failures.push(`Suite wajib kosong: ${run.label} tidak memiliki file tes pada cakupan`);
      console.log(
        `[ci] ${run.label}: failed, 0 ms, 0 file tes, 0 tes lulus, 0 terlewat, 0 duplikat`,
      );
      continue;
    }
    const pkg = packages.get(run.workspace);
    if (!pkg) {
      failures.push(`Workspace tidak dikenal: ${run.workspace}`);
      continue;
    }
    const rawScript = pkg.scripts[run.script];
    const scriptText = typeof rawScript === "string" ? rawScript : "";
    const isWrapper = /test-platform-database\.(?:mjs|ts|js)/.test(scriptText);
    const extraArgs = isWrapper
      ? ["--gemastik-vitest-stream-report"]
      : ["--reporter=default", `--reporter=${reporterPath}`];
    const invocation = npmInvocation([
      "run",
      run.script,
      "--workspace",
      pkg.name,
      "--",
      ...extraArgs,
    ]);
    const started = Date.now();
    const result = await runVitestStreaming({
      command: invocation.command,
      args: invocation.args,
      cwd: root,
      env: process.env,
    });
    const durationMs = Date.now() - started;
    const violations: string[] = [
      ...vitestConsolePayloadViolations(result.payloads, result.parseErrors),
    ];
    if (result.spawnError) violations.push(`proses gagal dimulai: ${result.spawnError}`);
    if (result.timedOut) violations.push("proses melewati batas waktu dan dihentikan");
    if (result.signal) violations.push(`proses dihentikan oleh sinyal ${result.signal}`);
    if (result.status !== null && result.status !== 0) {
      violations.push(`proses gagal dengan kode ${String(result.status)}`);
    }
    if (result.status === null && !result.spawnError && !result.signal && !result.timedOut) {
      violations.push("proses berakhir tanpa kode keluar");
    }
    let validation: ReturnType<typeof validateVitestReport> | null = null;
    if (result.payloads.length === 1) {
      try {
        validation = validateVitestReport(result.payloads[0], expected, root);
        if (!validation.ok) violations.push(...validation.violations);
      } catch (error) {
        violations.push(error instanceof Error ? error.message : String(error));
      }
    }
    const passed = violations.length === 0;
    const testFiles = validation?.summary.files ?? expected.files.length;
    const tests = validation?.summary.passed ?? 0;
    const skipped = validation?.summary.skipped ?? 0;
    const duplicates = validation?.duplicates.length ?? 0;
    console.log(
      `[ci] ${run.label}: ${passed ? "passed" : "failed"}, ${String(durationMs)} ms, ${String(testFiles)} file tes, ${String(tests)} tes lulus, ${String(skipped)} terlewat, ${String(duplicates)} duplikat`,
    );
    for (const violation of violations) {
      failures.push(`${run.label}: ${violation}`);
    }
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(sanitizeDiagnosticLine(failure));
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
