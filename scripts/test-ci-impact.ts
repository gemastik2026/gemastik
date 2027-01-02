import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { analyzeImpact, formatSummary, WORKSPACE_IDS } from "./ci/impact.ts";
import { evaluateFastGuard, findOpenPullRequest } from "./ci/open-pr.ts";
import { verifyRequiredJobs } from "./ci/verify-required-jobs.ts";

const baseWorkspaces = [
  "packages/mcp-apps",
  "systems/platform/web",
  "systems/platform/api",
  "systems/ppid/api",
  "systems/ppid/mcp-server",
  "systems/ppid/web",
  "systems/dukcapil/api",
  "systems/dukcapil/mcp-server",
  "systems/dpmptsp/api",
  "systems/dpmptsp/mcp-server",
];

function write(root: string, file: string, content: string): void {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function createRepo() {
  const root = mkdtempSync(path.join(tmpdir(), "impact-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  execFileSync("git", ["config", "user.name", "QA"], { cwd: root });
  execFileSync("git", ["config", "user.email", "qa@example.test"], { cwd: root });
  write(root, ".gitignore", "node_modules/\n");
  write(root, "docs/guide.md", "# Panduan\n");
  write(root, "contracts/shared.json", '{"version":1}\n');
  write(
    root,
    "package.json",
    JSON.stringify(
      {
        name: "impact-fixture",
        private: true,
        workspaces: baseWorkspaces,
        scripts: { verify: "node -e 0" },
      },
      null,
      2,
    ),
  );
  for (const workspace of baseWorkspaces) {
    write(
      root,
      `${workspace}/package.json`,
      JSON.stringify(
        {
          name: `@fixture/${workspace.replace(/\//g, "-")}`,
          private: true,
          scripts: { test: "vitest run" },
        },
        null,
        2,
      ),
    );
    write(root, `${workspace}/src/index.ts`, "export const value = 1;\n");
  }
  write(root, "systems/ai-plane/app/main.py", "def create_app():\n    return None\n");
  write(root, "systems/ai-plane/tests/unit/test_app.py", "def test_app():\n    assert True\n");
  write(root, "systems/ai-plane/tests/acceptance/test_live.py", "def test_live():\n    pass\n");
  write(
    root,
    "systems/platform/web/tests/unit/web.test.ts",
    'import { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  write(
    root,
    "systems/platform/api/test/unit/api.test.ts",
    'import { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  write(
    root,
    "systems/platform/api/test/integration/api-db.test.ts",
    'import { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  write(
    root,
    "systems/ppid/api/test/api.e2e.test.ts",
    'import { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  write(
    root,
    "systems/ppid/mcp-server/tests/core/server.test.ts",
    'import { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  write(
    root,
    "systems/ppid/mcp-server/tests/integration/real-ppid-api.test.ts",
    'import { it, expect } from "vitest";\nit("live", () => expect(true).toBe(true));\n',
  );
  write(
    root,
    "systems/dukcapil/api/test/integration.test.ts",
    'import { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  write(
    root,
    "systems/dukcapil/api/test/services.test.ts",
    'import { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  write(
    root,
    "systems/platform/web/tests/integration/ppid.test.ts",
    'import "../../../../ppid/mcp-server/src/index";\nimport { it, expect } from "vitest";\nit("works", () => expect(1).toBe(1));\n',
  );
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["commit", "-qm", "base"], { cwd: root });
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  return { root, base };
}

let counter = 0;
function commitChange(root: string, base: string, mutate: (root: string) => void): string {
  execFileSync("git", ["checkout", "-q", "-B", `case-${String(++counter)}`, base], { cwd: root });
  mutate(root);
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "change"], { cwd: root });
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

function change(root: string, base: string, mutate: (root: string) => void, mode = "pr") {
  const head = commitChange(root, base, mutate);
  return analyzeImpact({ root, mode, base, head });
}

void test("perubahan metadata tidak mengganti nama status validasi kode atau membatalkan verifier", () => {
  const workflow = (file: string): string =>
    readFileSync(path.join(import.meta.dirname, "../.github/workflows", file), "utf8");
  const pr = workflow("pr.yml");
  const trusted = workflow("trusted-quality.yml");
  const metadata = "github.event.action == 'edited' && github.event.changes.base == null";
  assert.ok(pr.includes("(" + metadata + ") && 'Metadata PR' || 'Validasi PR'"));
  assert.ok(pr.includes("(" + metadata + ") && 'pr-metadata' || 'pr-validation'"));
  assert.ok(pr.includes("(" + metadata + ") && '-metadata' || ''"));
  assert.ok(
    trusted.includes("!startsWith(github.event.workflow_run.display_title, 'Metadata PR ')"),
  );
  assert.ok(
    trusted.includes(
      "startsWith(github.event.workflow_run.display_title, 'Metadata PR ') && '-metadata' || ''",
    ),
  );
  assert.ok(workflow("fast.yml").includes("name: fast-typecheck"));
});

void test("PR menghentikan Fast dan memicu Trusted setelah validasi selesai", () => {
  const workflow = (file: string): string =>
    readFileSync(path.join(import.meta.dirname, "../.github/workflows", file), "utf8");
  const fast = workflow("fast.yml");
  assert.ok(fast.includes("types: [opened, reopened]"));
  assert.ok(fast.includes("github.event.pull_request.head.repo.id || github.repository_id"));
  assert.ok(fast.includes("github.head_ref || github.ref_name"));
  assert.ok(fast.includes("cancel-in-progress: true"));
  assert.ok(fast.includes("if: github.event_name == 'push' && github.event.deleted != true"));
  const trusted = workflow("trusted-quality.yml");
  assert.ok(trusted.includes("types: [completed]"));
  assert.ok(trusted.includes("github.event.workflow_run.conclusion != 'cancelled'"));
});

void test("Trusted quality policy mempertahankan pemicu otomatis, manual, dan verifier base", () => {
  const workflow = (file: string): string =>
    readFileSync(path.join(import.meta.dirname, "../.github/workflows", file), "utf8");
  const trusted = workflow("trusted-quality.yml");
  assert.ok(trusted.includes("  workflow_run:\n"));
  assert.ok(trusted.includes('    workflows: ["PR validation"]\n'));
  assert.ok(trusted.includes("  workflow_dispatch:\n"));
  assert.ok(trusted.includes("      pr_number:\n"));
  assert.ok(trusted.includes("      head_sha:\n"));
  assert.ok(trusted.includes("          ref: ${{ github.sha }}\n"));
  assert.ok(trusted.includes("          persist-credentials: false\n"));
  assert.ok(trusted.includes('node scripts/verify-trusted-quality.ts "$BASE" "$CANDIDATE"'));
  assert.ok(trusted.includes('test "$(git rev-parse FETCH_HEAD)" = "$CANDIDATE"'));
  assert.ok(trusted.includes('"refs/tags/quality-approved/$CANDIDATE^{commit}"'));
  assert.ok(trusted.includes("      statuses: write # izin: status-kualitas-tepercaya\n"));
  const pr = workflow("pr.yml");
  assert.ok(pr.includes("    uses: ./.github/workflows/security.yml\n"));
  assert.ok(pr.includes("node scripts/ci/verify-required-jobs.ts --require-security"));
});

void test("PR ber-target staging memakai deduplikasi staging dan menolak target lain", async () => {
  const requested: string[] = [];
  const pull = await findOpenPullRequest({
    repository: "example/repo",
    branch: "fitur",
    token: "token",
    fetchImpl: (url: string) => {
      requested.push(url);
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve([
            {
              state: "open",
              number: 51,
              html_url: "https://github.com/example/repo/pull/51",
              base: { ref: "staging", sha: "a".repeat(40) },
              head: {
                ref: "fitur",
                sha: "b".repeat(40),
                repo: { owner: { login: "example" } },
                user: { login: "example" },
              },
            },
          ]),
      });
    },
  });
  assert.equal(pull?.number, 51);
  assert.ok(requested[0]?.includes("base=staging"));
  assert.equal(requested[0]?.includes("base=main"), false);

  const guard = await evaluateFastGuard(
    { GITHUB_REPOSITORY: "example/repo", GITHUB_REF_NAME: "fitur", GH_TOKEN: "token" },
    (url: string) => {
      assert.ok(url.includes("base=staging"));
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve([
            {
              state: "open",
              number: 52,
              base: { ref: "staging", sha: "c".repeat(40) },
              head: {
                ref: "fitur",
                sha: "d".repeat(40),
                repo: { owner: { login: "example" } },
                user: { login: "example" },
              },
            },
          ]),
      });
    },
  );
  assert.equal(guard.open, true);
  assert.equal(guard.number, 52);

  const retargetedToMain = await findOpenPullRequest({
    repository: "example/repo",
    branch: "fitur",
    token: "token",
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve([
            {
              state: "open",
              number: 53,
              base: { ref: "main", sha: "e".repeat(40) },
              head: {
                ref: "fitur",
                sha: "f".repeat(40),
                repo: { owner: { login: "example" } },
                user: { login: "example" },
              },
            },
          ]),
      }),
  });
  assert.equal(retargetedToMain, null);
});

void test("Perubahan target base PR menjalankan validasi penuh dan status PR tetap tersedia", () => {
  const workflow = (file: string): string =>
    readFileSync(path.join(import.meta.dirname, "../.github/workflows", file), "utf8");
  const pr = workflow("pr.yml");
  assert.match(pr, /on:\n {2}pull_request:\n {4}branches:\n {6}- staging\n {6}- main\n {4}types:/);
  assert.ok(pr.includes("      - edited\n"));
  assert.ok(pr.includes("github.event.changes.base != null"));
  assert.ok(pr.includes("if: always()"));
  assert.ok(pr.includes("  pr-validation:\n"));
  assert.ok(pr.includes("node scripts/ci/verify-required-jobs.ts --require-security"));
  assert.ok(pr.includes("Tolak PR main tanpa pengecualian pemasangan"));
  assert.ok(pr.includes("CI_INSTALL_HEAD_SHA"));
  const reject = workflow("reject-main-pr.yml");
  assert.match(reject, /branches: \[main\]/);
  assert.ok(reject.includes("exit 1"));
  assert.ok(reject.includes("CI_INSTALL_HEAD_SHA"));
  assert.ok(reject.includes("CI_INSTALL_BASE_SHA"));
  const trusted = workflow("trusted-quality.yml");
  const workflowRunBlock = trusted.slice(
    trusted.indexOf("  workflow_run:\n"),
    trusted.indexOf("  workflow_dispatch:\n"),
  );
  assert.ok(workflowRunBlock.includes('    workflows: ["PR validation"]\n'));
  assert.equal(
    workflowRunBlock.includes("branches:"),
    false,
    "workflow_run tidak boleh difilter branches karena branch pemicu adalah head branch PR",
  );
  assert.ok(trusted.includes('.base.ref == "staging"'));
  assert.ok(trusted.includes(".base.repo.full_name == $repository"));
  assert.ok(trusted.includes(".head.sha == $candidate"));
  assert.ok(trusted.includes("fresh_json="));
  assert.ok(trusted.includes("context=trusted-quality-policy"));
});

function readWorkflowJobs(relativePath: string) {
  const content = readFileSync(path.join(import.meta.dirname, "..", relativePath), "utf8");
  const jobs = new Map<string, { condition: string; jobTokens: string[] }>();
  let inJobs = false;
  let current: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    if (/^\S/.test(line) && !line.startsWith("jobs:")) {
      inJobs = false;
      continue;
    }
    const jobMatch = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      current = jobMatch[1] ?? "";
      jobs.set(current, { condition: "", jobTokens: [] });
      continue;
    }
    if (!current) continue;
    const conditionMatch = /^ {4}if:\s+(.+)$/.exec(line);
    if (conditionMatch) {
      const condition = conditionMatch[1] ?? "";
      jobs.set(current, {
        condition,
        jobTokens: [
          ...condition.matchAll(
            /contains\(fromJSON\(needs\.changes\.outputs\.jobs\), '([^']+)'\)/g,
          ),
        ]
          .map((match) => match[1])
          .filter((token): token is string => typeof token === "string"),
      });
    }
  }
  return jobs;
}

function gatedWorkflowJobs(
  jobs: Map<string, { condition: string; jobTokens: string[] }>,
  selectedJobs: string[],
): Set<string> {
  const selected = new Set(selectedJobs);
  const result = new Set<string>();
  for (const [name, job] of jobs) {
    if (name === "pr-validation") continue;
    if (job.jobTokens.length === 0 || job.jobTokens.some((token) => selected.has(token))) {
      result.add(name);
    }
  }
  return result;
}

void test("Markdown biasa memilih dokumentasi, format, dan kebijakan", () => {
  const { root, base } = createRepo();
  try {
    const result = change(root, base, (cwd) => {
      write(cwd, "docs/catatan.md", "# Catatan\n");
    });
    assert.equal(result.fullCoverage, false);
    assert.deepEqual(result.workspaces, []);
    assert.deepEqual(result.jobs.pr.sort(), [
      "changes",
      "docs",
      "format",
      "knip",
      "policy",
      "policy-config",
    ]);
    assert.equal(result.jobs.pr.includes("format"), true);
    assert.equal(result.jobs.pr.includes("unit-tests"), false);
    assert.equal(result.jobs.pr.includes("integration-tests"), false);
    assert.match(formatSummary(result), /Cakupan penuh: `false`/);
    const fast = change(
      root,
      base,
      (cwd) => {
        write(cwd, "docs/catatan.md", "# Catatan\n");
      },
      "fast",
    );
    assert.deepEqual(fast.jobs.fast.sort(), ["changes", "docs", "format"]);
    const prWorkflow = readWorkflowJobs(".github/workflows/pr.yml");
    assert.deepEqual(
      [...gatedWorkflowJobs(prWorkflow, result.jobs.pr)].sort(),
      [...result.jobs.pr, "security"].sort(),
    );
    const fastWorkflow = readWorkflowJobs(".github/workflows/fast.yml");
    assert.deepEqual([...gatedWorkflowJobs(fastWorkflow, fast.jobs.fast)].sort(), [
      "changes",
      "docs",
      "guard",
      "secrets",
      "tools",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Perubahan global memilih seluruh pekerjaan PR terdaftar", () => {
  const { root, base } = createRepo();
  try {
    const result = change(root, base, (cwd) => {
      write(cwd, ".github/workflows/contoh.yml", "name: Contoh\n");
    });
    const expected = [
      "changes",
      "policy-config",
      "policy",
      "generated-ui",
      "contract-checks",
      "lint",
      "typecheck",
      "ts-no-any",
      "ts-coverage",
      "knip",
      "format",
      "unit-tests",
      "integration-tests",
      "ai-plane",
      "sql-lint",
      "docker-lint",
      "build-definition",
    ];
    assert.equal(result.fullCoverage, true);
    assert.deepEqual([...result.jobs.pr].sort(), [...expected].sort());
    const prWorkflow = readWorkflowJobs(".github/workflows/pr.yml");
    assert.deepEqual(
      [...prWorkflow.keys()].filter((name) => name !== "pr-validation").sort(),
      [...expected, "docs", "security"].sort(),
    );
    assert.deepEqual(
      [...gatedWorkflowJobs(prWorkflow, result.jobs.pr)].sort(),
      [...expected, "security"].sort(),
    );
    for (const file of [".github/workflows/fast.yml", ".github/workflows/pr.yml"]) {
      const content = readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
      assert.equal(content.includes("contains(needs.changes.outputs.jobs"), false);
      assert.equal(content.includes("contains(fromJSON(needs.changes.outputs.jobs)"), true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Perubahan AI Plane saja tidak memilih job tes Node", () => {
  const { root, base } = createRepo();
  try {
    const mutate = (cwd: string) => {
      write(cwd, "systems/ai-plane/app/main.py", "def create_app():\n    return 1\n");
    };
    const pr = change(root, base, mutate);
    assert.equal(pr.fullCoverage, false);
    assert.deepEqual(pr.workspaces, ["systems/ai-plane"]);
    assert.deepEqual(pr.suites.unit, ["systems/ai-plane:pytest"]);
    assert.equal(pr.jobs.pr.includes("unit-tests"), false);
    assert.equal(pr.jobs.pr.includes("integration-tests"), false);
    assert.equal(pr.jobs.pr.includes("lint"), false);
    assert.equal(pr.jobs.pr.includes("typecheck"), false);
    assert.equal(pr.jobs.pr.includes("ai-plane"), true);
    const fast = change(root, base, mutate, "fast");
    assert.equal(fast.jobs.fast.includes("unit-tests"), false);
    assert.equal(fast.jobs.fast.includes("lint"), false);
    assert.equal(fast.jobs.fast.includes("python-lint"), true);
    assert.equal(fast.jobs.fast.includes("python-format"), true);
    assert.equal(fast.jobs.fast.includes("python-typecheck"), true);
    assert.equal(fast.jobs.fast.includes("policy"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Perubahan AI Plane bersama Node memilih job Node dan AI Plane", () => {
  const { root, base } = createRepo();
  try {
    const mutate = (cwd: string) => {
      write(cwd, "systems/ai-plane/app/main.py", "def create_app():\n    return 2\n");
      write(cwd, "systems/platform/web/src/index.ts", "export const value = 9;\n");
    };
    const pr = change(root, base, mutate);
    assert.equal(pr.fullCoverage, false);
    assert.ok(pr.workspaces.includes("systems/ai-plane"));
    assert.ok(pr.workspaces.includes("systems/platform/web"));
    assert.equal(pr.jobs.pr.includes("unit-tests"), true);
    assert.equal(pr.jobs.pr.includes("integration-tests"), true);
    assert.equal(pr.jobs.pr.includes("lint"), true);
    assert.equal(pr.jobs.pr.includes("typecheck"), true);
    assert.equal(pr.jobs.pr.includes("ai-plane"), true);
    const fast = change(root, base, mutate, "fast");
    assert.equal(fast.jobs.fast.includes("unit-tests"), true);
    assert.equal(fast.jobs.fast.includes("lint"), true);
    assert.equal(fast.jobs.fast.includes("python-lint"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("CLI impact menulis array pekerjaan aktif ke GITHUB_OUTPUT", () => {
  const { root, base } = createRepo();
  try {
    const head = commitChange(root, base, (cwd) => {
      write(cwd, "docs/catatan.md", "# Catatan\n");
    });
    const output = path.join(root, "github-output.txt");
    const summary = path.join(root, "github-summary.md");
    execFileSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "ci", "impact.ts"),
        "--mode",
        "pr",
        "--base",
        base,
        "--head",
        head,
        "--github-summary",
        "--github-output",
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
      },
    );
    const lines = readFileSync(output, "utf8").split(/\r?\n/);
    const jobsLine = lines.find((line) => line.startsWith("jobs="));
    assert.ok(jobsLine);
    const parsedJobs: unknown = JSON.parse(jobsLine.slice("jobs=".length));
    const jobs = z.array(z.string()).parse(parsedJobs);
    assert.equal(Array.isArray(jobs), true);
    assert.deepEqual([...jobs].sort(), [
      "changes",
      "docs",
      "format",
      "knip",
      "policy",
      "policy-config",
    ]);
    const selectionLine = lines.find((line) => line.startsWith("selection_json="));
    assert.ok(selectionLine);
    const selectionSchema = z
      .object({
        jobs: z
          .object({
            pr: z.array(z.string()),
            main: z.array(z.string()),
          })
          .loose(),
      })
      .loose();
    const selection = selectionSchema.parse(
      JSON.parse(selectionLine.slice("selection_json=".length)),
    );
    assert.equal(Array.isArray(selection.jobs.pr), true);
    assert.equal(selection.jobs.main.includes("images"), false);
    assert.equal(selection.jobs.main.includes("build-definition"), true);
    const heredocIndex = lines.indexOf("selection<<__CI_SELECTION__");
    assert.ok(heredocIndex >= 0);
    const heredocText = lines[heredocIndex + 1];
    assert.ok(heredocText);
    const heredocSelection: unknown = JSON.parse(heredocText);
    assert.deepEqual(heredocSelection, selection);
    assert.equal(lines[heredocIndex + 2], "__CI_SELECTION__");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Web Platform memilih tes web terkait tanpa Pytest atau instansi lain", () => {
  const { root, base } = createRepo();
  try {
    const result = change(root, base, (cwd) => {
      write(cwd, "systems/platform/web/src/index.ts", "export const value = 2;\n");
    });
    assert.equal(result.fullCoverage, false);
    assert.deepEqual(result.workspaces, ["systems/platform/web"]);
    assert.deepEqual(result.suites.unit, ["systems/platform/web:vitest-unit"]);
    assert.deepEqual(result.suites.integration, ["systems/platform/web:vitest-integration"]);
    assert.equal(result.jobs.pr.includes("ai-plane"), false);
    assert.equal(result.jobs.pr.includes("lint"), true);
    assert.equal(result.jobs.pr.includes("unit-tests"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("MCP Apps memilih tiga MCP server dan verifikasi generated UI", () => {
  const { root, base } = createRepo();
  try {
    const result = change(root, base, (cwd) => {
      write(cwd, "packages/mcp-apps/src/index.ts", "export const value = 3;\n");
    });
    for (const workspace of [
      "packages/mcp-apps",
      "systems/ppid/mcp-server",
      "systems/dukcapil/mcp-server",
      "systems/dpmptsp/mcp-server",
    ]) {
      assert.ok(result.workspaces.includes(workspace), workspace);
    }
    assert.equal(result.jobs.pr.includes("generated-ui"), true);
    assert.equal(result.jobs.pr.includes("knip"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("API Dukcapil memilih MCP server instansi", () => {
  const { root, base } = createRepo();
  try {
    const result = change(root, base, (cwd) => {
      write(cwd, "systems/dukcapil/api/src/index.ts", "export const value = 4;\n");
    });
    assert.deepEqual(result.workspaces, ["systems/dukcapil/api", "systems/dukcapil/mcp-server"]);
    assert.deepEqual(result.suites.integration, ["systems/dukcapil/api:sqlite-integration"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("PPID MCP dan kontrak memilih Platform API dan web terkait", () => {
  const { root, base } = createRepo();
  try {
    const contract = change(root, base, (cwd) => {
      write(cwd, "systems/ppid/contracts/ppid-integration-v1.json", '{"version":2}\n');
    });
    for (const workspace of [
      "systems/ppid/api",
      "systems/ppid/mcp-server",
      "systems/platform/api",
      "systems/platform/web",
    ]) {
      assert.ok(contract.workspaces.includes(workspace), workspace);
    }
    assert.equal(contract.workspaces.includes("systems/ai-plane"), false);
    const mcp = change(root, base, (cwd) => {
      write(cwd, "systems/ppid/mcp-server/src/index.ts", "export const value = 5;\n");
    });
    for (const workspace of ["systems/ppid/api", "systems/platform/api", "systems/platform/web"]) {
      assert.ok(mcp.workspaces.includes(workspace), workspace);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Kontrak bersama memilih semua produsen dan konsumen termasuk AI Plane", () => {
  const { root, base } = createRepo();
  try {
    const result = change(root, base, (cwd) => {
      write(cwd, "contracts/shared.json", '{"version":2}\n');
    });
    assert.deepEqual([...result.workspaces].sort(), [...WORKSPACE_IDS].sort());
    assert.equal(result.jobs.pr.includes("ai-plane"), true);
    assert.equal(result.jobs.pr.includes("integration-tests"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Rename lintas workspace memengaruhi pemilik lama dan baru", () => {
  const { root, base } = createRepo();
  try {
    const result = change(root, base, (cwd) => {
      unlinkSync(path.join(cwd, "systems/platform/api/src/index.ts"));
      write(cwd, "systems/platform/web/src/moved.ts", "export const value = 6;\n");
    });
    const files = result.files.map((item) => `${String(item.status)}:${item.path}`);
    assert.ok(files.includes("D:systems/platform/api/src/index.ts"));
    assert.ok(files.includes("A:systems/platform/web/src/moved.ts"));
    assert.ok(result.workspaces.includes("systems/platform/api"));
    assert.ok(result.workspaces.includes("systems/platform/web"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Path tidak dikenal, lock root, dan dependensi dinamis memperluas cakupan", () => {
  const { root, base } = createRepo();
  try {
    const unknown = change(root, base, (cwd) => {
      write(cwd, "misterius/data.bin", "abc");
    });
    assert.equal(unknown.fullCoverage, true);
    assert.deepEqual(unknown.workspaces, [...WORKSPACE_IDS].sort());
    const lock = change(root, base, (cwd) => {
      write(cwd, "package-lock.json", '{"lockfileVersion":3}\n');
    });
    assert.equal(lock.fullCoverage, true);
    assert.match(lock.fallbackReasons.join(" "), /lock root/);
    const dynamic = change(root, base, (cwd) => {
      write(
        cwd,
        "systems/platform/api/src/loader.ts",
        "export async function load(name: string) { return import(name); }\n",
      );
    });
    assert.equal(dynamic.fullCoverage, true);
    assert.match(dynamic.fallbackReasons.join(" "), /dinamis/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Base tidak tersedia atau diff tidak valid memilih cakupan penuh", () => {
  const { root, base } = createRepo();
  try {
    const missing = analyzeImpact({ root, mode: "pr", base: "0".repeat(40), head: base });
    assert.equal(missing.fullCoverage, true);
    assert.deepEqual(missing.workspaces, [...WORKSPACE_IDS].sort());
    assert.ok(missing.jobs.pr.includes("lint"));
    const main = analyzeImpact({ root, mode: "main", head: base });
    assert.equal(main.fullCoverage, true);
    assert.equal(main.compareHeadTree, base);
    assert.deepEqual(main.workspaces, [...WORKSPACE_IDS].sort());
    assert.ok(main.suites.unit.includes("systems/ai-plane:pytest"));
    assert.ok(main.suites.integration.includes("systems/platform/api:postgres-integration"));
    assert.equal(main.jobs.main.includes("images"), false);
    assert.ok(main.jobs.main.includes("build-definition"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Fast memakai merge-base origin/staging bukan origin/main", () => {
  const { root, base } = createRepo();
  try {
    const mainCommit = commitChange(root, base, (cwd) => {
      write(cwd, "systems/platform/api/src/index.ts", "export const value = 100;\n");
    });
    const stagingCommit = commitChange(root, mainCommit, (cwd) => {
      write(cwd, "systems/platform/api/src/index.ts", "export const value = 101;\n");
    });
    execFileSync("git", ["update-ref", "refs/remotes/origin/main", mainCommit], { cwd: root });
    execFileSync("git", ["update-ref", "refs/remotes/origin/staging", stagingCommit], {
      cwd: root,
    });
    const head = commitChange(root, stagingCommit, (cwd) => {
      write(cwd, "docs/catatan.md", "# Catatan\n");
    });
    const result = analyzeImpact({ root, mode: "fast", head });
    assert.equal(result.base, stagingCommit);
    assert.equal(result.fullCoverage, false);
    assert.deepEqual(result.workspaces, []);
    assert.equal(result.jobs.fast.includes("docs"), true);
    assert.equal(result.jobs.fast.includes("format"), true);
    assert.equal(result.jobs.fast.includes("unit-tests"), false);
    const missingStaging = createRepo();
    try {
      execFileSync("git", ["update-ref", "refs/remotes/origin/main", missingStaging.base], {
        cwd: missingStaging.root,
      });
      const feature = commitChange(missingStaging.root, missingStaging.base, (cwd) => {
        write(cwd, "docs/catatan.md", "# Catatan\n");
      });
      const fallback = analyzeImpact({ root: missingStaging.root, mode: "fast", head: feature });
      assert.equal(fallback.base, null);
      assert.equal(fallback.fullCoverage, true);
      assert.match(fallback.fallbackReasons.join(" "), /origin\/staging/);
    } finally {
      rmSync(missingStaging.root, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Mode main selalu memilih cakupan penuh dan seluruh pekerjaan main", () => {
  const { root, base } = createRepo();
  try {
    const head = commitChange(root, base, (cwd) => {
      write(cwd, "docs/catatan.md", "# Catatan\n");
    });
    const main = analyzeImpact({ root, mode: "main", head });
    assert.equal(main.fullCoverage, true);
    assert.equal(main.compareBaseTree, base);
    assert.equal(main.compareHeadTree, head);
    assert.deepEqual(main.workspaces, [...WORKSPACE_IDS].sort());
    assert.deepEqual(
      main.files.map((item) => item.path),
      ["docs/catatan.md"],
    );
    for (const job of [
      "changes",
      "policy",
      "generated-ui",
      "docs",
      "contract-checks",
      "lint",
      "typecheck",
      "ts-no-any",
      "ts-coverage",
      "knip",
      "format",
      "unit-tests",
      "integration-tests",
      "ai-plane",
      "sql-lint",
      "docker-lint",
      "build-definition",
    ]) {
      assert.ok(main.jobs.main.includes(job), job);
    }
    assert.equal(main.jobs.main.includes("images"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Suite integrasi dan live dipisahkan", () => {
  const { root, base } = createRepo();
  try {
    const ppid = change(root, base, (cwd) => {
      write(cwd, "systems/ppid/api/src/index.ts", "export const value = 7;\n");
    });
    assert.ok(ppid.suites.integration.includes("systems/ppid/api:vitest-integration"));
    assert.equal(
      ppid.suites.unit.some((suite) => suite.startsWith("systems/ppid/api")),
      false,
    );
    const platform = change(root, base, (cwd) => {
      write(cwd, "systems/platform/api/src/index.ts", "export const value = 8;\n");
    });
    assert.ok(platform.suites.unit.includes("systems/platform/api:vitest-unit"));
    assert.ok(platform.suites.integration.includes("systems/platform/api:postgres-integration"));
    const web = change(root, base, (cwd) => {
      write(cwd, "systems/ppid/mcp-server/tests/core/server.test.ts", 'import "vitest";\n');
    });
    assert.ok(web.suites.live.includes("systems/ppid/mcp-server:vitest-live"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Pemeriksa riwayat berjalan di changes sebelum dampak memakai SHA event asli", () => {
  const pr = readFileSync(path.join(import.meta.dirname, "../.github/workflows/pr.yml"), "utf8");
  const changesStart = pr.indexOf("  changes:\n");
  const policyConfigStart = pr.indexOf("  policy-config:\n");
  assert.ok(changesStart >= 0 && policyConfigStart > changesStart);
  const changesJob = pr.slice(changesStart, policyConfigStart);
  assert.ok(
    changesJob.includes(
      "if: (github.event.action != 'edited' || github.event.changes.base != null)",
    ),
  );
  const checkoutFetchesAll = changesJob.indexOf("fetch-depth: 0");
  const setupNode = changesJob.indexOf(
    "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
  );
  const checkerStepStart = changesJob.indexOf("- name: Periksa riwayat PR");
  const checkerRun = changesJob.indexOf("node scripts/ci/check-pr-history.ts");
  const impactStepStart = changesJob.indexOf("- name: Hitung dampak dengan pemilih yang dipatok");
  const impactId = changesJob.indexOf("id: impact");
  assert.ok(checkoutFetchesAll >= 0 && checkoutFetchesAll < checkerRun);
  assert.ok(setupNode >= 0 && setupNode < checkerRun);
  assert.ok(checkerStepStart >= 0 && checkerStepStart < checkerRun);
  assert.ok(impactStepStart > checkerRun && impactId > checkerRun);
  const checkerBlock = changesJob.slice(checkerStepStart, impactStepStart);
  assert.ok(checkerBlock.includes("BASE_SHA: ${{ github.event.pull_request.base.sha }}"));
  assert.ok(checkerBlock.includes("HEAD_SHA: ${{ github.event.pull_request.head.sha }}"));
  assert.ok(checkerBlock.includes("^[0-9a-f]{40}$"));
  assert.ok(
    checkerBlock.includes(
      'node scripts/ci/check-pr-history.ts "$BASE_SHA" "$HEAD_SHA" --github-summary',
    ),
  );
  assert.equal(checkerBlock.includes(".merge_commit_sha"), false);
  assert.equal(checkerBlock.includes("github.sha"), false);
  const prTrigger = pr.slice(0, pr.indexOf("concurrency:"));
  for (const activity of ["opened", "synchronize", "reopened", "edited"]) {
    assert.ok(prTrigger.includes(`      - ${activity}\n`), activity);
  }
});

void test("Kegagalan changes menggagalkan pr-validation ketika seleksi tidak tersedia", () => {
  const pr = readFileSync(path.join(import.meta.dirname, "../.github/workflows/pr.yml"), "utf8");
  const validationStart = pr.indexOf("  pr-validation:\n");
  assert.ok(validationStart >= 0);
  const validation = pr.slice(validationStart);
  assert.ok(validation.includes("    if: always()\n"));
  assert.ok(validation.includes("      - changes\n"));
  const verifyStart = validation.indexOf("- name: Cocokkan hasil pekerjaan wajib");
  assert.ok(verifyStart >= 0);
  const verifyBlock = validation.slice(verifyStart);
  assert.ok(
    verifyBlock.includes(
      "if: github.event.action != 'edited' || github.event.changes.base != null",
    ),
  );
  assert.ok(verifyBlock.includes("NEEDS_JSON: ${{ toJSON(needs) }}"));
  assert.ok(verifyBlock.includes("SELECTION_JSON: ${{ needs.changes.outputs.selection }}"));
  assert.ok(verifyBlock.includes("node scripts/ci/verify-required-jobs.ts --require-security"));
  assert.ok(validation.includes("github.event.pull_request.base.ref == 'main'"));

  const failed = verifyRequiredJobs({
    selection: null,
    needs: {
      security: { result: "success" },
      changes: { result: "failure" },
      policy: { result: "skipped" },
    },
    mode: "pr",
    requireSecurity: true,
  });
  assert.equal(failed.ok, false);
  assert.ok(failed.errors.some((error) => error.includes("changes berstatus failure")));
  assert.ok(failed.errors.some((error) => error.includes("Seleksi dampak tidak tersedia")));
});
