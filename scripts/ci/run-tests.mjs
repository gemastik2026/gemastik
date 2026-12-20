import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const root = process.cwd();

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

function testFileCount(workspace) {
  const candidates = [];
  try {
    const listing = spawnSync("git", ["ls-files", `${workspace}/`], {
      cwd: root,
      encoding: "utf8",
    });
    for (const file of (listing.stdout ?? "").split(/\r?\n/)) {
      if (
        /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)[^/]+_test\.py$|(?:^|\/)test_[^/]+\.py$/.test(
          file,
        )
      ) {
        candidates.push(file);
      }
    }
  } catch {
    return 0;
  }
  return candidates.length;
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
  const summaries = [];
  for (const run of runs) {
    const started = Date.now();
    const result = spawnSync(
      NPM,
      ["run", run.script, `--workspace`, packages.get(run.workspace).name],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 128 * 1024 * 1024,
        env: process.env,
        shell: false,
      },
    );
    const durationMs = Date.now() - started;
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    process.stdout.write(output);
    const matches = [...output.matchAll(/Tests\s+(\d+)\s+passed/g)];
    const testCount =
      matches.length > 0 ? matches.reduce((total, match) => total + Number(match[1]), 0) : null;
    const summary = {
      label: run.label,
      durationMs,
      testFiles: testFileCount(run.workspace),
      tests: testCount,
      status: result.status === 0 ? "passed" : "failed",
    };
    summaries.push(summary);
    console.log(
      `[ci] ${summary.label}: ${summary.status}, ${summary.durationMs} ms, ${summary.testFiles} file tes${summary.tests === null ? "" : `, ${summary.tests} tes lulus`}`,
    );
    if (result.status !== 0) {
      failures.push(`${run.label} gagal dengan kode ${String(result.status ?? "unknown")}`);
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      `## Tes ${options.kind}`,
      "",
      "| Pekerjaan | Status | Waktu | File | Tes lulus |",
      "| --- | --- | ---: | ---: | ---: |",
      ...summaries.map(
        (summary) =>
          `| ${summary.label} | ${summary.status} | ${summary.durationMs} ms | ${summary.testFiles} | ${summary.tests ?? "-"} |`,
      ),
      "",
    ];
    import("node:fs").then((fs) =>
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n")),
    );
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
