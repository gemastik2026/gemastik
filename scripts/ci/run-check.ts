import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = process.cwd();
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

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
  fullCoverage: boolean;
  files: string[];
  workspaces: string[];
  mode: string;
  jobs: Record<string, string[]>;
  suites: { unit: string[]; integration: string[] };
}

interface CheckOptions {
  check: string;
  selectionFile: string | null;
}

interface PackageInfo {
  name: string;
  scripts: Record<string, unknown>;
}

interface RunOptions {
  cwd?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  files?: number | undefined;
}

interface RunSummary {
  label: string;
  durationMs: number;
  status: "passed" | "failed";
  tests: number | null;
  files: number | null;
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

function normalizeSelection(raw: unknown): Selection {
  const record = isRecord(raw) ? raw : {};
  const jobsRaw = record["jobs"];
  const jobs: Record<string, string[]> = {};
  if (isRecord(jobsRaw)) {
    for (const [key, value] of Object.entries(jobsRaw)) {
      if (isUnknownArray(value)) jobs[key] = stringArray(value);
    }
  }
  const suitesRaw = isRecord(record["suites"]) ? record["suites"] : {};
  return {
    fullCoverage: Boolean(record["fullCoverage"]),
    files: stringArray(record["files"]),
    workspaces: stringArray(record["workspaces"]),
    mode: typeof record["mode"] === "string" ? record["mode"] : "",
    jobs,
    suites: {
      unit: stringArray(suitesRaw["unit"]),
      integration: stringArray(suitesRaw["integration"]),
    },
  };
}

function parseArgs(argv: string[]): CheckOptions {
  const parsed: { check: string | null; selectionFile: string | null } = {
    check: null,
    selectionFile: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") parsed.check = argv[++index] ?? null;
    else if (arg === "--selection") parsed.selectionFile = argv[++index] ?? null;
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  const check = parsed.check;
  if (!check) throw new Error("--check wajib diisi");
  return { check, selectionFile: parsed.selectionFile };
}

function loadSelection(file: string | null): Selection {
  if (file) {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return normalizeSelection(parsed);
  }
  const envSelection = process.env["CI_SELECTION"];
  if (envSelection) {
    const parsed: unknown = JSON.parse(envSelection);
    return normalizeSelection(parsed);
  }
  throw new Error("CI_SELECTION atau --selection wajib tersedia");
}

function packageMap(): Map<string, PackageInfo> {
  const rootManifestRaw: unknown = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""),
  );
  const rootManifest = isRecord(rootManifestRaw) ? rootManifestRaw : {};
  const result = new Map<string, PackageInfo>();
  for (const workspace of stringArray(rootManifest["workspaces"])) {
    const file = path.join(root, workspace, "package.json");
    if (!existsSync(file)) continue;
    const pkgRaw: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    const pkg = isRecord(pkgRaw) ? pkgRaw : {};
    const scriptsRaw = pkg["scripts"];
    result.set(workspace, {
      name: typeof pkg["name"] === "string" ? pkg["name"] : "",
      scripts: isRecord(scriptsRaw) ? scriptsRaw : {},
    });
  }
  return result;
}

function rootFilesChanged(selection: Selection): boolean {
  if (selection.fullCoverage) return true;
  const workspaces = selection.workspaces;
  return selection.files.some(
    (file) => !workspaces.some((workspace) => file.startsWith(`${workspace}/`)),
  );
}

const npmBin = path.join(root, "node_modules", "prettier", "bin", "prettier.cjs");

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const selection = loadSelection(options.selectionFile);
  const packages = packageMap();
  const workspaceNames = selection.workspaces;
  const summaries: RunSummary[] = [];
  const failures: string[] = [];
  const run = (
    label: string,
    command: string,
    args: string[],
    optionsForRun: RunOptions = {},
  ): boolean => {
    const started = Date.now();
    const result = spawnSync(command, args, {
      cwd: optionsForRun.cwd ?? root,
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
      env: { ...process.env, ...(optionsForRun.env ?? {}) },
      shell: false,
    });
    const durationMs = Date.now() - started;
    const output = `${outputText(result.stdout)}\n${outputText(result.stderr)}`;
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    const matches = [...output.matchAll(/Tests\s+(\d+)\s+passed/g)];
    const tests =
      matches.length > 0
        ? matches.reduce((total, match) => total + Number(match[1] ?? 0), 0)
        : null;
    const summary: RunSummary = {
      label,
      durationMs,
      status: result.status === 0 ? "passed" : "failed",
      tests,
      files: optionsForRun.files ?? null,
    };
    summaries.push(summary);
    console.log(
      `[ci] ${label}: ${summary.status}, ${String(durationMs)} ms${summary.tests === null ? "" : `, ${String(summary.tests)} tes`}${summary.files === null ? "" : `, ${String(summary.files)} file`}`,
    );
    if (result.status !== 0) {
      failures.push(`${label} gagal dengan kode ${statusText(result.status)}`);
    }
    return result.status === 0;
  };
  const runNpm = (script: string, extra: string[] = [], optionsForRun: RunOptions = {}): boolean =>
    run(
      `npm run ${script}${extra.length ? ` ${extra.join(" ")}` : ""}`,
      NPM,
      ["run", script, ...extra],
      optionsForRun,
    );
  const node = process.execPath;
  const scriptsDir = path.join(root, "scripts");
  switch (options.check) {
    case "docs":
      runNpm("verify:layout");
      runNpm("verify:docs");
      break;
    case "policy": {
      runNpm("verify:comments");
      runNpm("verify:dependencies");
      run("test:comments", node, [path.join(scriptsDir, "test-comments.ts")]);
      if (
        !selection.jobs[selection.mode]?.includes("docs") &&
        (selection.fullCoverage ||
          selection.files.some((file) => /\.(?:md|mdx)$/i.test(file)) ||
          rootFilesChanged(selection))
      ) {
        runNpm("verify:layout");
        runNpm("verify:docs");
      }
      if (
        selection.fullCoverage ||
        workspaceNames.some((workspace) => workspace.startsWith("systems/ppid")) ||
        selection.files.some((file) => file.startsWith("contracts/"))
      ) {
        if (!selection.jobs[selection.mode]?.includes("contract-checks"))
          runNpm("verify:ppid-mcp-cutover");
      }
      if (
        selection.fullCoverage ||
        selection.files.some((file) =>
          /(?:scripts\/(?:verify|test|quality|ci)|eslint\.config|tsconfig|knip\.json|package\.json)/.test(
            file,
          ),
        )
      ) {
        if (selection.mode !== "fast") {
          for (const script of [
            "test:ci-warnings",
            "test:ci-dependencies",
            "test:ci-inventory",
            "test:ci-impact",
            "test:static-analysis",
            "test:eslint-config",
            "test:nest-modules",
          ])
            runNpm(script);
          run("test:quality-policy", node, [path.join(scriptsDir, "test-quality-policy.ts")]);
          run("test:strict-lint", node, [path.join(scriptsDir, "test-strict-lint.ts")]);
        }
      }
      break;
    }
    case "generated-ui":
      runNpm("verify:ui-generated");
      break;
    case "contract-checks":
      runNpm("verify:ppid-mcp-cutover");
      break;
    case "lint": {
      if (rootFilesChanged(selection)) runNpm("lint:root");
      for (const workspace of workspaceNames) {
        if (workspace === "systems/ai-plane") continue;
        const pkg = packages.get(workspace);
        if (!pkg?.scripts["lint"]) {
          failures.push(`Workspace ${workspace} tidak memiliki skrip lint`);
          continue;
        }
        run(`lint ${workspace}`, NPM, ["run", "lint", "--workspace", pkg.name]);
      }
      break;
    }
    case "typecheck": {
      if (rootFilesChanged(selection)) runNpm("typecheck:root");
      for (const workspace of workspaceNames) {
        if (workspace === "systems/ai-plane") continue;
        const pkg = packages.get(workspace);
        if (!pkg?.scripts["typecheck"]) {
          failures.push(`Workspace ${workspace} tidak memiliki skrip typecheck`);
          continue;
        }
        run(`typecheck ${workspace}`, NPM, ["run", "typecheck", "--workspace", pkg.name]);
      }
      break;
    }
    case "format": {
      if (selection.fullCoverage || selection.files.length > 400) {
        runNpm("format:check");
      } else {
        const files = selection.files.filter((file) => existsSync(path.join(root, file)));
        if (files.length > 0 && existsSync(npmBin)) {
          run(
            `prettier ${String(files.length)} file`,
            node,
            [npmBin, "--check", "--ignore-unknown", ...files],
            { files: files.length },
          );
        }
      }
      break;
    }
    case "python-lint":
      run("ruff check", node, [
        path.join(scriptsDir, "ci/python-quality.ts"),
        "ruff",
        "check",
        "--ignore-noqa",
      ]);
      break;
    case "python-format":
      run("ruff format --check", node, [
        path.join(scriptsDir, "ci/python-quality.ts"),
        "ruff",
        "format",
        "--check",
      ]);
      break;
    case "sql-lint": {
      const sqlFiles = selection.files.filter(
        (file) => /\.sql$/i.test(file) && existsSync(path.join(root, file)),
      );
      run("sqlfluff", node, [
        path.join(scriptsDir, "ci", "lint-sql.ts"),
        ...(selection.fullCoverage ? [] : sqlFiles),
      ]);
      break;
    }
    case "docker-lint":
      run("lint Dockerfile", node, [path.join(scriptsDir, "lint-dockerfiles.ts")]);
      break;
    case "build-definition":
      runNpm("verify:dockerfiles");
      runNpm("verify:compose");
      run("rencana build", node, [path.join(scriptsDir, "ci", "build-plan.ts"), "--json"]);
      break;
    case "knip":
      runNpm("knip");
      runNpm("knip:strict");
      break;
    case "ts-no-any":
      run("pemeriksaan any", node, [path.join(scriptsDir, "ci", "check-any.ts")], {
        env: { NODE_OPTIONS: "--max-old-space-size=6144" },
      });
      break;
    case "ts-coverage":
      run("cakupan statis", node, [path.join(scriptsDir, "ci", "static-coverage.ts")]);
      break;
    case "unit-tests":
      run("unit test", node, [path.join(scriptsDir, "ci", "run-tests.ts"), "--kind", "unit"], {
        env: { CI_SELECTION: JSON.stringify(selection) },
      });
      break;
    case "integration-tests":
      run(
        "integration test",
        node,
        [path.join(scriptsDir, "ci", "run-tests.ts"), "--kind", "integration"],
        {
          env: { CI_SELECTION: JSON.stringify(selection) },
        },
      );
      break;
    case "ai-plane": {
      const integration = selection.suites.integration.some((suite) =>
        suite.startsWith("systems/ai-plane"),
      );
      run(
        "AI Plane",
        node,
        [
          path.join(scriptsDir, "ci", "run-ai-plane.ts"),
          ...(integration || selection.fullCoverage ? ["--integration"] : []),
        ],
        { env: { CI_SELECTION: JSON.stringify(selection) } },
      );
      break;
    }
    default:
      throw new Error(`Pemeriksaan tidak dikenal: ${options.check}`);
  }
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryFile) {
    const lines = [
      `## Pemeriksaan ${options.check}`,
      "",
      "| Unit | Status | Waktu | File | Tes |",
      "| --- | --- | ---: | ---: | ---: |",
      ...summaries.map(
        (summary) =>
          `| ${summary.label} | ${summary.status} | ${String(summary.durationMs)} ms | ${summary.files === null ? "-" : String(summary.files)} | ${summary.tests === null ? "-" : String(summary.tests)} |`,
      ),
      "",
    ];
    appendFileSync(summaryFile, lines.join("\n"));
  }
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
