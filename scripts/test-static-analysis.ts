import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { deriveBuildPlan, filterPlan, slugFor, toMatrix } from "./ci/build-plan.ts";
import { checkRepositoryForAny } from "./ci/check-any.ts";
import {
  createImageFilesystemEvaluator,
  inspectImageConfig,
  inspectImageFilesystem,
} from "./ci/inspect-image.ts";
import { evaluateFastGuard, findOpenPullRequest } from "./ci/open-pr.ts";
import { verifyStaticCoverage } from "./ci/static-coverage.ts";
import { validateCodeqlSarif } from "./ci/validate-codeql.ts";
import { verifyRequiredJobs } from "./ci/verify-required-jobs.ts";
import { sanitizeEvidence } from "./lib/evidence.ts";
import { stringifyJson } from "./lib/json.ts";

function write(root: string, file: string, content: string): void {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function createTsRepo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "static-analysis-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["config", "user.name", "QA"], { cwd: root });
  execFileSync("git", ["config", "user.email", "qa@example.test"], { cwd: root });
  write(root, ".gitignore", "node_modules/\n");
  write(
    root,
    "tsconfig.json",
    stringifyJson(
      {
        compilerOptions: {
          strict: true,
          noImplicitAny: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          noEmit: true,
        },
        include: ["src/**/*.ts", "eslint.config.ts"],
      },
      null,
      2,
    ),
  );
  write(
    root,
    "eslint.config.ts",
    'export default [{ files: ["**/*.{js,mjs,ts,mts}"], rules: { "no-undef": "error" } }];\n',
  );
  for (const [file, content] of Object.entries(files)) write(root, file, content);
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["commit", "-qm", "base"], { cwd: root });
  return root;
}

void test("check-any menolak any eksplisit, inferensi, alias, dan struktur tersarang", () => {
  const root = createTsRepo({
    "src/main.ts": [
      'export const raw: any = JSON.parse("{}");',
      'export const inferred = JSON.parse("{}");',
      "export type Alias = { nested: { values: any[] } };",
      "export const value = 1;",
      "",
    ].join("\n"),
  });
  try {
    const result = checkRepositoryForAny(root);
    assert.equal(result.ok, false);
    assert.ok(result.findings.length >= 3, stringifyJson(result.findings));
    assert.ok(result.findings.some((item) => /Sintaks any eksplisit/.test(item.message)));
    assert.ok(result.findings.some((item) => /Tipe any/.test(item.message)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("check-any menolak inferensi generik dari Response.json", () => {
  const root = createTsRepo({ "src/main.ts": "export const raw = new Response().json();" });
  try {
    assert.equal(checkRepositoryForAny(root).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("check-any menerima unknown yang divalidasi guard", () => {
  const root = createTsRepo({
    "src/main.ts": [
      "function parse(input: string): string {",
      "  const raw: unknown = JSON.parse(input);",
      "  if (typeof raw === 'object' && raw !== null && 'value' in raw && typeof raw.value === 'string') {",
      "    return raw.value;",
      "  }",
      "  throw new Error('invalid');",
      "}",
      "export const value = parse('{}');",
      "",
    ].join("\n"),
  });
  try {
    const result = checkRepositoryForAny(root);
    assert.deepEqual(result.findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("validasi SARIF CodeQL merangkum dan memblokir laporan gagal atau bertemuan", () => {
  const root = mkdtempSync(path.join(tmpdir(), "codeql-sarif-"));
  const sarif = (runs: unknown[]) => stringifyJson({ version: "2.1.0", runs });
  const run = (overrides: Record<string, unknown> = {}) => ({
    tool: { driver: { name: "CodeQL" } },
    invocations: [{ executionSuccessful: true }],
    results: [],
    ...overrides,
  });
  try {
    write(root, "ok/actions.sarif", sarif([run()]));
    const clean = validateCodeqlSarif("actions", path.join(root, "ok"));
    assert.equal(clean.ok, true, clean.errors.join("\n"));
    assert.match(clean.lines[0] ?? "", /CodeQL actions: files=1 runs=1 results=0/);
    assert.match(clean.lines[1] ?? "", /execution=success results=0/);

    write(
      root,
      "finding/python.sarif",
      sarif([
        run({
          results: [
            {
              ruleId: "py/example",
              kind: "problem",
              level: "error",
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: "systems/ai-plane/app/main.py" },
                    region: { startLine: 42 },
                  },
                },
              ],
            },
          ],
        }),
      ]),
    );
    const finding = validateCodeqlSarif("python", path.join(root, "finding"));
    assert.equal(finding.ok, false);
    const findingOutput = finding.lines.join("\n");
    assert.match(findingOutput, /results=1/);
    assert.match(findingOutput, /kinds=problem/);
    assert.match(findingOutput, /rules=py\/example/);
    assert.match(findingOutput, /systems\/ai-plane\/app\/main\.py:42/);

    write(
      root,
      "failed/javascript-typescript.sarif",
      sarif([run({ invocations: [{ executionSuccessful: false }] })]),
    );
    const failed = validateCodeqlSarif("javascript-typescript", path.join(root, "failed"));
    assert.equal(failed.ok, false);
    assert.match(failed.lines.join("\n"), /execution=failure/);

    write(root, "broken/actions.sarif", "{");
    assert.equal(validateCodeqlSarif("actions", path.join(root, "broken")).ok, false);
    write(root, "empty/actions.sarif", sarif([]));
    assert.equal(validateCodeqlSarif("actions", path.join(root, "empty")).ok, false);
    assert.equal(validateCodeqlSarif("actions", path.join(root, "missing")).ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("cakupan statis membandingkan inventaris Git dengan compiler dan lint", async () => {
  const root = createTsRepo({
    "src/main.ts": "export const value = 1;\n",
  });
  try {
    const covered = await verifyStaticCoverage(root);
    assert.equal(covered.ok, false);
    assert.ok(covered.errors.some((error) => error.includes("parser bertipe")));
    assert.ok(covered.errors.some((error) => error.includes("wajib error")));
    assert.deepEqual(covered.missingFromProgram, []);
    write(root, "extra/baru.ts", "export const extra = 2;\n");
    const extra = await verifyStaticCoverage(root);
    assert.equal(extra.ok, false);
    assert.ok(extra.missingFromProgram.includes("extra/baru.ts"));
    write(root, "infra/ephemeral-staging/tool.mjs", "export const tool = 1;\n");
    const template = await verifyStaticCoverage(root);
    assert.ok(template.errors.some((error) => error.includes("infra/ephemeral-staging/tool.mjs")));
    write(root, "extra/terlarang.mjs", "export const terlarang = 1;\n");
    const forbidden = await verifyStaticCoverage(root);
    assert.ok(forbidden.errors.some((error) => error.includes("extra/terlarang.mjs")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("fast guard mendeteksi PR terbuka dan melanjutkan saat API gagal", async () => {
  const requested: string[] = [];
  const fetchOpen = (url: string) => {
    requested.push(url);
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve([
          {
            state: "open",
            number: 42,
            html_url: "https://github.com/example/repo/pull/42",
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
  };
  const pull = await findOpenPullRequest({
    repository: "example/repo",
    branch: "fitur",
    token: "token",
    fetchImpl: fetchOpen,
  });
  assert.equal(pull?.number, 42);
  assert.ok(requested[0]?.includes("base=staging"));
  const opened = await evaluateFastGuard(
    { GITHUB_REPOSITORY: "example/repo", GITHUB_REF_NAME: "fitur", GH_TOKEN: "token" },
    fetchOpen,
  );
  assert.equal(opened.open, true);
  assert.equal(opened.number, 42);
  const retargeted = await findOpenPullRequest({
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
              number: 43,
              base: { ref: "main", sha: "c".repeat(40) },
              head: {
                ref: "fitur",
                sha: "d".repeat(40),
                repo: { owner: { login: "example" } },
                user: { login: "example" },
              },
            },
          ]),
      }),
  });
  assert.equal(retargeted, null);
  const deduplicated = await findOpenPullRequest({
    repository: "example/repo",
    branch: "fitur",
    token: "token",
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve([
            {
              state: "closed",
              number: 41,
              base: { ref: "staging", sha: "a".repeat(40) },
              head: {
                ref: "fitur",
                sha: "b".repeat(40),
                repo: { owner: { login: "example" } },
                user: { login: "example" },
              },
            },
            {
              state: "open",
              number: 44,
              base: { ref: "staging", sha: "a".repeat(40) },
              head: {
                ref: "fitur",
                sha: "e".repeat(40),
                repo: { owner: { login: "example" } },
                user: { login: "other" },
              },
            },
          ]),
      }),
  });
  assert.equal(deduplicated?.number, 44);
  const failed = await evaluateFastGuard(
    { GITHUB_REPOSITORY: "example/repo", GITHUB_REF_NAME: "fitur", GH_TOKEN: "token" },
    () =>
      Promise.resolve({
        ok: false,
        status: 503,
        text: () => Promise.resolve("unavailable"),
      }),
  );
  assert.equal(failed.open, false);
  assert.match(failed.error ?? "", /503/);
});

void test("pemeriksaan status wajib menolak pekerjaan hilang, gagal, atau dilewati", () => {
  const selection = { jobs: { pr: ["changes", "policy-config", "lint"] } };
  const good = verifyRequiredJobs({
    selection,
    needs: {
      changes: { result: "success" },
      "policy-config": { result: "success" },
      lint: { result: "success" },
      "unit-tests": { result: "skipped" },
    },
  });
  assert.equal(good.ok, true, good.errors.join("\n"));
  const skipped = verifyRequiredJobs({
    selection,
    needs: {
      changes: { result: "success" },
      "policy-config": { result: "success" },
      lint: { result: "skipped" },
    },
  });
  assert.equal(skipped.ok, false);
  assert.ok(skipped.errors.some((message) => message.includes("lint")));
  const missing = verifyRequiredJobs({
    selection,
    needs: { changes: { result: "success" }, lint: { result: "success" } },
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((message) => message.includes("hilang")));
  const failed = verifyRequiredJobs({
    selection,
    needs: {
      changes: { result: "failure" },
      "policy-config": { result: "cancelled" },
      lint: { result: "success" },
    },
  });
  assert.equal(failed.ok, false);
  const matrix = verifyRequiredJobs({
    selection,
    jobResults: [
      { name: "changes", result: "success" },
      { name: "policy-config", result: "success" },
      { name: "lint", result: "success" },
      { name: "build (${{ matrix.dockerfile }})", result: "failure" },
    ],
  });
  assert.equal(matrix.ok, false);
  const mainSelection = {
    jobs: { main: ["changes", "policy", "build-definition"] },
  };
  const mainNeeds = {
    prepare: { result: "success" },
    security: { result: "success" },
    changes: { result: "success" },
    policy: { result: "success" },
    "build-definition": { result: "success" },
  };
  assert.equal(
    verifyRequiredJobs({
      selection: mainSelection,
      needs: mainNeeds,
      mode: "main",
      requireSecurity: true,
    }).ok,
    true,
  );
  assert.equal(
    verifyRequiredJobs({
      selection: mainSelection,
      needs: { ...mainNeeds, security: { result: "failure" } },
      mode: "main",
      requireSecurity: true,
    }).ok,
    false,
  );
});

void test("CLI verifier membaca NEEDS_JSON dan memblokir hasil wajib tidak sukses", () => {
  const root = mkdtempSync(path.join(tmpdir(), "verify-required-jobs-"));
  const selection = {
    mode: "pr",
    fullCoverage: false,
    jobs: {
      fast: [],
      pr: ["changes", "policy-config", "docs", "format", "policy"],
      main: [],
    },
  };
  const selected = selection.jobs.pr;
  const workflowJobs = [
    "changes",
    "policy-config",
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
  ];
  const makeNeeds = (overrides: Record<string, string> = {}) =>
    Object.fromEntries(
      workflowJobs.map((name) => [
        name,
        {
          result: overrides[name] ?? (selected.includes(name) ? "success" : "skipped"),
        },
      ]),
    );
  const script = path.join(import.meta.dirname, "ci", "verify-required-jobs.ts");
  const run = (needs: Record<string, { result: string }>) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NEEDS_JSON: stringifyJson(needs),
      SELECTION_JSON: stringifyJson(selection),
    };
    delete env["CI_SELECTION"];
    delete env["JOB_RESULTS_JSON"];
    delete env["GITHUB_STEP_SUMMARY"];
    return spawnSync(process.execPath, [script], { cwd: root, env, encoding: "utf8" });
  };
  try {
    const success = run(makeNeeds());
    assert.equal(success.status, 0, success.stderr);
    for (const result of ["failure", "cancelled", "skipped"]) {
      const failed = run(makeNeeds({ docs: result }));
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /docs/);
    }
    const missingNeeds = makeNeeds();
    delete missingNeeds["format"];
    const missing = run(missingNeeds);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /hilang/);
    const unexpected = run(makeNeeds({ lint: "success" }));
    assert.equal(unexpected.status, 1);
    assert.match(unexpected.stderr, /lint/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("inspeksi offline image menolak entrypoint uji, env uji, dan dependensi pengujian", () => {
  const badConfig = inspectImageConfig(
    {
      Config: {
        User: "0",
        Env: ["NODE_ENV=test", "VITEST=true"],
        Entrypoint: ["node"],
        Cmd: ["node_modules/vitest/vitest.mjs", "run"],
      },
    },
    { requireNonRoot: true },
  );
  assert.equal(badConfig.errors.length >= 3, true);
  const files = inspectImageFilesystem(
    [
      { name: "usr/src/app/node_modules/vitest/index.js" },
      { name: "usr/src/app/tests/helper.test.ts" },
      { name: "usr/src/app/.env" },
      { name: "usr/src/app/dist/main.js" },
    ],
    { WorkingDir: "/usr/src/app", Cmd: ["node", "dist/main.js"] },
    { expectedRuntimeEnv: "node" },
  );
  assert.ok(files.errors.some((message) => message.includes("vitest")));
  assert.ok(files.errors.some((message) => message.includes("Artefak pengujian")));
  assert.ok(files.errors.some((message) => message.includes("environment")));
  const goodConfig = inspectImageConfig(
    {
      Config: {
        User: "10001",
        Env: ["NODE_ENV=production"],
        Entrypoint: ["node"],
        Cmd: ["dist/main.js"],
      },
    },
    { requireNonRoot: true },
  );
  assert.deepEqual(goodConfig.errors, []);
  const goodFiles = inspectImageFilesystem(
    [{ name: "usr/src/app/dist/main.js" }, { name: "usr/src/app/node_modules/zod/index.js" }],
    { WorkingDir: "/usr/src/app", Cmd: ["node", "dist/main.js"] },
    { expectedRuntimeEnv: "node" },
  );
  assert.deepEqual(goodFiles.errors, []);
});

void test("evaluator inspeksi image streaming memeriksa entrypoint dan artefak per entri", () => {
  const config = {
    WorkingDir: "/usr/src/app",
    Entrypoint: ["node"],
    Cmd: ["dist/main.js"],
    Env: ["NODE_ENV=production"],
  };
  const evaluator = createImageFilesystemEvaluator(config, { expectedRuntimeEnv: "node" });
  for (const name of [
    "usr/src/app/dist/main.js",
    "usr/src/app/node_modules/vitest/index.js",
    "usr/src/app/.env",
    "usr/src/app/tests/helper.test.ts",
  ]) {
    evaluator.add(name);
  }
  const streamed = evaluator.finish();
  const arrayResult = inspectImageFilesystem(
    [
      { name: "usr/src/app/dist/main.js" },
      { name: "usr/src/app/node_modules/vitest/index.js" },
      { name: "usr/src/app/.env" },
      { name: "usr/src/app/tests/helper.test.ts" },
    ],
    config,
    { expectedRuntimeEnv: "node" },
  );
  assert.equal(streamed.fileCount, arrayResult.fileCount);
  assert.deepEqual(streamed.errors, arrayResult.errors);
  assert.ok(streamed.errors.some((message) => message.includes("vitest")));
  assert.ok(streamed.errors.some((message) => message.includes("environment")));
  const missingEntrypoint = createImageFilesystemEvaluator(config);
  missingEntrypoint.add("usr/src/app/dist/other.js");
  assert.ok(
    missingEntrypoint
      .finish()
      .errors.some((message) => message.includes("Entrypoint produksi tidak ditemukan")),
  );
});

void test("rencana build mengelompokkan layanan identik dan memisahkan AI berat", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const plan = deriveBuildPlan({ root });
  assert.equal(plan.ok, true, plan.failures.join("\n"));
  assert.equal(plan.failures.length, 0);
  const platform = plan.targets.find((item) => item.services.includes("platform-api"));
  assert.ok(platform);
  assert.deepEqual([...platform.services].sort(), [
    "platform-api",
    "platform-attachment-worker",
    "platform-knowledge-worker",
    "platform-scraping-worker",
  ]);
  const heavy = plan.targets.filter((item) => item.heavy);
  assert.ok(heavy.length >= 1);
  assert.ok(
    heavy.every(
      (item) => item.dockerfile.includes("mineru") || item.services.includes("ai-inference"),
    ),
  );
  const standard = filterPlan(plan, "standard");
  const aiDb = filterPlan(plan, "ai-db");
  assert.equal(aiDb.length, 1);
  assert.ok(aiDb[0]?.dockerfile.endsWith("systems/ai-plane/postgres/Dockerfile"));
  assert.ok(
    standard.every((item) => !item.heavy && !item.dockerfile.includes("postgres/Dockerfile")),
  );
  for (const entry of toMatrix(plan)) {
    assert.match(entry.slug, /^[a-z0-9-]+$/);
    assert.ok(entry.slug.length <= 80);
  }
  const firstTarget = plan.targets[0];
  assert.ok(firstTarget);
  assert.match(slugFor(firstTarget), /^[a-z0-9-]+$/);
});

void test("sanitizeEvidence membersihkan karakter kontrol tanpa mengubah masukan", () => {
  const input = {
    "kunci\u0007": "baris1\nbaris2\t\u0000\u001f\u007f",
    nested: [{ value: "\u0001aman" }],
  };
  const clean = z
    .object({
      "kunci ": z.string(),
      nested: z.array(z.object({ value: z.string() })),
    })
    .parse(sanitizeEvidence(input));

  assert.equal(clean["kunci "], "baris1\nbaris2\t   ");
  assert.equal(clean.nested[0]?.value, " aman");
  assert.equal(input["kunci\u0007"], "baris1\nbaris2\t\u0000\u001f\u007f");
  let deep: unknown = "akhir";
  for (let index = 0; index < 20; index += 1) deep = { next: deep };
  assert.match(stringifyJson(sanitizeEvidence(deep)), /\[dipotong\]/);
});

void test("skrip uji Compose memakai direktori sementara privat dan membersihkannya saat gagal", () => {
  const script = readFileSync(path.join(import.meta.dirname, "test-ppid-compose.ts"), "utf8");
  assert.ok(
    script.includes('fs.mkdtempSync(path.join(os.tmpdir(), "ppid-compose-test-"))'),
    "Direktori sementara privat tidak ditemukan",
  );
  assert.ok(script.includes("mode: 0o600"), "Berkas environment harus privat");
  assert.ok(
    script.includes(
      '  } finally {\n    compose("down", "-v");\n    fs.rmSync(tempDir, { recursive: true, force: true });\n  }',
    ),
    "Pembersihan direktori sementara pada finally tidak ditemukan",
  );
});
