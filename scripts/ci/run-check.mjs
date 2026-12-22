import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = process.cwd();
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

function parseArgs(argv) {
  const options = { check: null, selectionFile: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") options.check = argv[++index];
    else if (arg === "--selection") options.selectionFile = argv[++index];
    else throw new Error(`Argumen tidak dikenal: ${arg}`);
  }
  if (!options.check) throw new Error("--check wajib diisi");
  return options;
}

function loadSelection(file) {
  if (file) return JSON.parse(readFileSync(file, "utf8"));
  if (process.env.CI_SELECTION) return JSON.parse(process.env.CI_SELECTION);
  throw new Error("CI_SELECTION atau --selection wajib tersedia");
}

function packageMap() {
  const manifest = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""),
  );
  const result = new Map();
  for (const workspace of manifest.workspaces ?? []) {
    const file = path.join(root, workspace, "package.json");
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    result.set(workspace, { name: pkg.name, scripts: pkg.scripts ?? {} });
  }
  return result;
}

function rootFilesChanged(selection) {
  if (selection.fullCoverage) return true;
  const workspaces = selection.workspaces ?? [];
  return (selection.files ?? []).some(
    (file) => !workspaces.some((workspace) => file.startsWith(`${workspace}/`)),
  );
}

const npmBin = path.join(root, "node_modules", "prettier", "bin", "prettier.cjs");

function main() {
  const options = parseArgs(process.argv.slice(2));
  const selection = loadSelection(options.selectionFile);
  const packages = packageMap();
  const workspaceNames = selection.workspaces ?? [];
  const summaries = [];
  const failures = [];
  const run = (label, command, args, optionsForRun = {}) => {
    const started = Date.now();
    const result = spawnSync(command, args, {
      cwd: optionsForRun.cwd ?? root,
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
      env: { ...process.env, ...(optionsForRun.env ?? {}) },
      shell: false,
    });
    const durationMs = Date.now() - started;
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    const matches = [...output.matchAll(/Tests\s+(\d+)\s+passed/g)];
    const tests =
      matches.length > 0 ? matches.reduce((total, match) => total + Number(match[1]), 0) : null;
    const summary = {
      label,
      durationMs,
      status: result.status === 0 ? "passed" : "failed",
      tests,
      files: optionsForRun.files ?? null,
    };
    summaries.push(summary);
    console.log(
      `[ci] ${label}: ${summary.status}, ${durationMs} ms${summary.tests === null ? "" : `, ${summary.tests} tes`}${summary.files === null ? "" : `, ${summary.files} file`}`,
    );
    if (result.status !== 0) {
      failures.push(`${label} gagal dengan kode ${String(result.status ?? "unknown")}`);
    }
    return result.status === 0;
  };
  const runNpm = (script, extra = [], optionsForRun = {}) =>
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
      run("test:comments", node, [path.join(scriptsDir, "test-comments.mjs")]);
      if (
        !selection.jobs?.[selection.mode]?.includes("docs") &&
        (selection.fullCoverage ||
          (selection.files ?? []).some((file) => /\.(?:md|mdx)$/i.test(file)) ||
          rootFilesChanged(selection))
      ) {
        runNpm("verify:layout");
        runNpm("verify:docs");
      }
      if (
        selection.fullCoverage ||
        workspaceNames.some((workspace) => workspace.startsWith("systems/ppid")) ||
        (selection.files ?? []).some((file) => file.startsWith("contracts/"))
      ) {
        if (!selection.jobs?.[selection.mode]?.includes("contract-checks"))
          runNpm("verify:ppid-mcp-cutover");
      }
      if (
        selection.fullCoverage ||
        (selection.files ?? []).some((file) =>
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
          run("test:quality-policy", node, [path.join(scriptsDir, "test-quality-policy.mjs")]);
          run("test:strict-lint", node, [path.join(scriptsDir, "test-strict-lint.mjs")]);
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
        if (!pkg?.scripts.lint) {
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
        if (!pkg?.scripts.typecheck) {
          failures.push(`Workspace ${workspace} tidak memiliki skrip typecheck`);
          continue;
        }
        run(`typecheck ${workspace}`, NPM, ["run", "typecheck", "--workspace", pkg.name]);
      }
      break;
    }
    case "format": {
      if (selection.fullCoverage || (selection.files?.length ?? 0) > 400) {
        runNpm("format:check");
      } else {
        const files = (selection.files ?? []).filter((file) => existsSync(path.join(root, file)));
        if (files.length > 0 && existsSync(npmBin)) {
          run(
            `prettier ${files.length} file`,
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
        path.join(scriptsDir, "ci/python-quality.mjs"),
        "ruff",
        "check",
        "--ignore-noqa",
      ]);
      break;
    case "python-format":
      run("ruff format --check", node, [
        path.join(scriptsDir, "ci/python-quality.mjs"),
        "ruff",
        "format",
        "--check",
      ]);
      break;
    case "sql-lint": {
      const sqlFiles = (selection.files ?? []).filter(
        (file) => /\.sql$/i.test(file) && existsSync(path.join(root, file)),
      );
      run("sqlfluff", node, [
        path.join(scriptsDir, "ci", "lint-sql.mjs"),
        ...(selection.fullCoverage ? [] : sqlFiles),
      ]);
      break;
    }
    case "docker-lint":
      run("lint Dockerfile", node, [path.join(scriptsDir, "lint-dockerfiles.mjs")]);
      break;
    case "build-definition":
      runNpm("verify:dockerfiles");
      runNpm("verify:compose");
      run("rencana build", node, [path.join(scriptsDir, "ci", "build-plan.mjs"), "--json"]);
      break;
    case "knip":
      runNpm("knip");
      runNpm("knip:strict");
      break;
    case "ts-no-any":
      run("pemeriksaan any", node, [path.join(scriptsDir, "ci", "check-any.mjs")], {
        env: { NODE_OPTIONS: "--max-old-space-size=6144" },
      });
      break;
    case "ts-coverage":
      run("cakupan statis", node, [path.join(scriptsDir, "ci", "static-coverage.mjs")]);
      break;
    case "unit-tests":
      run("unit test", node, [path.join(scriptsDir, "ci", "run-tests.mjs"), "--kind", "unit"], {
        env: { CI_SELECTION: JSON.stringify(selection) },
      });
      break;
    case "integration-tests":
      run(
        "integration test",
        node,
        [path.join(scriptsDir, "ci", "run-tests.mjs"), "--kind", "integration"],
        {
          env: { CI_SELECTION: JSON.stringify(selection) },
        },
      );
      break;
    case "ai-plane": {
      const integration = (selection.suites?.integration ?? []).some((suite) =>
        suite.startsWith("systems/ai-plane"),
      );
      run(
        "AI Plane",
        node,
        [
          path.join(scriptsDir, "ci", "run-ai-plane.mjs"),
          ...(integration || selection.fullCoverage ? ["--integration"] : []),
        ],
        { env: { CI_SELECTION: JSON.stringify(selection) } },
      );
      break;
    }
    default:
      throw new Error(`Pemeriksaan tidak dikenal: ${options.check}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      `## Pemeriksaan ${options.check}`,
      "",
      "| Unit | Status | Waktu | File | Tes |",
      "| --- | --- | ---: | ---: | ---: |",
      ...summaries.map(
        (summary) =>
          `| ${summary.label} | ${summary.status} | ${summary.durationMs} ms | ${summary.files ?? "-"} | ${summary.tests ?? "-"} |`,
      ),
      "",
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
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
