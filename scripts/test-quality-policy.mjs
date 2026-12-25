import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  verifyPackageScripts,
  verifyToolConfigs,
  verifyWorkflowSafety,
} from "./ci/policy-requirements.mjs";
import { readFileSync } from "node:fs";

const actualRoot = join(import.meta.dirname, "..");
const source = (file) => readFileSync(join(actualRoot, file), "utf8");
for (const workflow of [".github/workflows/pr.yml", ".github/workflows/main.yml"]) {
  const content = source(workflow);
  assert.deepEqual(verifyWorkflowSafety({ [workflow]: content }), []);
  const typescriptContent = content.replace(/\.mjs\b/g, ".ts");
  assert.deepEqual(verifyWorkflowSafety({ [workflow]: typescriptContent }), []);
  for (const weakened of [
    content.replace("node scripts/ci/strict.mjs npm ci", "npm ci"),
    content.replace("--strict-peer-deps", "--legacy-peer-deps"),
    content.replace("node scripts/ci/strict.mjs python -m pip", "python -m pip"),
    typescriptContent.replace("node scripts/ci/strict.ts npm ci", "npm ci"),
    typescriptContent.replace("node scripts/ci/strict.ts python -m pip", "python -m pip"),
  ])
    assert.ok(verifyWorkflowSafety({ [workflow]: weakened }).length);
}
const mainWorkflow = ".github/workflows/main.yml";
assert.ok(
  verifyWorkflowSafety({
    [mainWorkflow]: source(mainWorkflow).replace("npm run audit:dependencies", "true"),
  }).length,
);
assert.ok(
  verifyWorkflowSafety({
    [mainWorkflow]: source(mainWorkflow).replace(
      "node scripts/ci/strict.mjs npm run audit:dependencies",
      "npm run audit:dependencies",
    ),
  }).length,
);
assert.ok(
  verifyWorkflowSafety({
    [mainWorkflow]: source(mainWorkflow)
      .replace(/\.mjs\b/g, ".ts")
      .replace(
        "node scripts/ci/strict.ts npm run audit:dependencies",
        "npm run audit:dependencies",
      ),
  }).length,
);
const fastFile = ".github/workflows/fast.yml";
assert.deepEqual(verifyWorkflowSafety({ [fastFile]: source(fastFile) }), []);
assert.deepEqual(
  verifyWorkflowSafety({ [fastFile]: source(fastFile).replace(/\.mjs\b/g, ".ts") }),
  [],
);
assert.ok(
  verifyWorkflowSafety({ [fastFile]: source(fastFile).replace("ty check", "true") }).length,
);
assert.ok(
  verifyWorkflowSafety({
    [fastFile]: source(fastFile)
      .replace(/\.mjs\b/g, ".ts")
      .replace("ty check", "true"),
  }).length,
);

const mandatoryBaseScripts = {
  "format:check": "prettier --check .",
  "lint:python": "node scripts/ci/python-quality.mjs ruff check --ignore-noqa",
  "format:check:python": "node scripts/ci/python-quality.mjs ruff format --check",
  "typecheck:python": "node scripts/ci/python-quality.mjs ty check",
  "test:ci-python": "node --test scripts/test-ci-python.mjs",
  "verify:comments": "node scripts/verify-comments.mjs",
  "verify:docs": "node scripts/verify-docs.mjs",
  "verify:dependencies": "python -I scripts/ci/dependencies.py",
  "audit:dependencies": "python -I scripts/ci/dependencies.py --audit",
  "lint:sql": "node scripts/ci/lint-sql.mjs",
  "lint:docker": "node scripts/lint-dockerfiles.mjs",
  lint: "npm run lint:root",
  typecheck: "npm run typecheck:root",
  test: "npm test",
  build: "node scripts/compose-build.mjs",
  verify: "npm run verify:layout && node scripts/verify-docs.mjs",
};
const mandatoryBaseManifest = { scripts: mandatoryBaseScripts };
const mandatoryTsScripts = Object.fromEntries(
  Object.entries(mandatoryBaseScripts).map(([key, value]) => [
    key,
    value.replace(/\.mjs\b/g, ".ts"),
  ]),
);
const mandatoryTsFiles = [
  "scripts/ci/python-quality.ts",
  "scripts/ci/lint-sql.ts",
  "scripts/lint-dockerfiles.ts",
  "scripts/verify-comments.ts",
  "scripts/verify-docs.ts",
];
assert.deepEqual(
  verifyPackageScripts({ scripts: mandatoryTsScripts }, mandatoryBaseManifest, mandatoryTsFiles),
  [],
);
assert.ok(
  verifyPackageScripts(
    {
      scripts: Object.fromEntries(
        Object.entries(mandatoryTsScripts).filter(([key]) => key !== "verify:comments"),
      ),
    },
    mandatoryBaseManifest,
    mandatoryTsFiles,
  ).some((error) => error.includes("verify:comments")),
);
assert.ok(
  verifyPackageScripts(
    {
      scripts: {
        ...mandatoryTsScripts,
        "verify:docs": "scripts/verify-docs.ts",
      },
    },
    mandatoryBaseManifest,
    mandatoryTsFiles,
  ).some((error) => error.includes("verify:docs")),
);
assert.ok(
  verifyPackageScripts(
    {
      scripts: {
        ...mandatoryTsScripts,
        "lint:sql": "scripts/ci/lint-sql.ts node",
      },
    },
    mandatoryBaseManifest,
    mandatoryTsFiles,
  ).length > 0,
);
const configs = [
  "systems/ai-plane/ruff.toml",
  "scripts/ci/ty.toml",
  "systems/ai-plane/pyproject.toml",
  "scripts/requirements-quality.in",
];
assert.deepEqual(verifyToolConfigs(configs, source, new Set(configs), source), []);
for (const [target, from, to] of [
  ["scripts/ci/ty.toml", '"error"', '"ignore"'],
  ["systems/ai-plane/ruff.toml", '"ALL"', '"E"'],
  ["systems/ai-plane/ruff.toml", "[lint]", 'ignore = ["ANN"]\n[lint]'],
  ["systems/ai-plane/ruff.toml", "[lint]", '[lint]\ndummy-variable-rgx = ".*"'],
  [
    "systems/ai-plane/pyproject.toml",
    'testpaths = ["tests"]',
    'addopts = "-k example"\ntestpaths = ["tests"]',
  ],
]) {
  const changed = (file) => (file === target ? source(file).replace(from, to) : source(file));
  assert.ok(verifyToolConfigs(configs, changed, new Set(configs), source).length);
}
const cwd = mkdtempSync(join(tmpdir(), "quality-policy-"));
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function write(file, content) {
  const target = join(cwd, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}
function remove(file) {
  unlinkSync(join(cwd, file));
}
function commit(message = "QA") {
  git("add", "-A");
  git("-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "-qm", message);
  return git("rev-parse", "HEAD");
}
function reset(base) {
  git("checkout", "-q", "--force", base);
  git("reset", "-q", "--hard", base);
  git("clean", "-qfd");
}
function tag(sha) {
  git("tag", "-f", `quality-approved/${sha}`, sha);
}
function spawnScript(script, ...args) {
  return spawnSync(process.execPath, [join(actualRoot, "scripts", script), ...args], {
    cwd,
    encoding: "utf8",
  });
}
function checkTrusted(base, candidate, expected) {
  const run = spawnScript("verify-trusted-quality.mjs", base, candidate);
  assert.equal(run.status, expected, `${run.stdout}\n${run.stderr}`);
  return run;
}
function checkPolicy(base, candidate, expected) {
  const run = spawnScript("verify-quality-policy.mjs", base, candidate);
  assert.equal(run.status, expected, `${run.stdout}\n${run.stderr}`);
  return run;
}

const toolVersions = {
  "@darraghor/eslint-plugin-nestjs-typed": "7.2.5",
  "@eslint/js": "10.0.1",
  "@next/eslint-plugin-next": "16.5.3",
  "@typescript-eslint/parser": "8.64.0",
  "@ysknsid25/eslint-plugin-react": "1.0.1",
  "class-validator": "0.14.3",
  eslint: "10.17.0",
  "eslint-import-resolver-typescript": "4.4.6",
  "eslint-plugin-import-x": "4.20.4",
  "eslint-plugin-jsx-a11y-x": "0.2.1",
  "eslint-plugin-react-hooks": "7.1.1",
  "eslint-plugin-react-refresh": "0.5.8",
  "eslint-plugin-security": "4.2.1",
  knip: "6.57.0",
  prettier: "3.10.2",
  typescript: "6.0.3",
  "typescript-eslint": "8.64.0",
};
const mandatoryRules = {
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-unsafe-assignment": "error",
  "@typescript-eslint/no-unsafe-argument": "error",
  "@typescript-eslint/no-unsafe-call": "error",
  "@typescript-eslint/no-unsafe-member-access": "error",
  "@typescript-eslint/no-unsafe-return": "error",
  "@typescript-eslint/no-unsafe-type-assertion": "error",
  "@typescript-eslint/no-unsafe-unary-minus": "error",
  "@typescript-eslint/no-non-null-assertion": "error",
  "@typescript-eslint/no-floating-promises": "error",
  "@typescript-eslint/no-misused-promises": "error",
  "@typescript-eslint/switch-exhaustiveness-check": "error",
};
const requiredCompilerOptions = {
  strict: true,
  noImplicitAny: true,
  strictNullChecks: true,
  useUnknownInCatchVariables: true,
  strictBindCallApply: true,
  strictFunctionTypes: true,
  strictPropertyInitialization: true,
  noImplicitThis: true,
  strictBuiltinIteratorReturn: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  noImplicitReturns: true,
  noPropertyAccessFromIndexSignature: true,
  noFallthroughCasesInSwitch: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noUncheckedSideEffectImports: true,
  forceConsistentCasingInFileNames: true,
  skipLibCheck: false,
  allowUnreachableCode: false,
  allowUnusedLabels: false,
};
const rulesLiteral = JSON.stringify(mandatoryRules, null, 2)
  .split("\n")
  .map((line, index) => (index === 0 ? line : `  ${line}`))
  .join("\n");

function appEslintConfig() {
  return [
    'import tseslint from "typescript-eslint";',
    "export default [",
    "  {",
    '    files: ["**/*.{js,mjs,ts,tsx}"],',
    '    plugins: { "@typescript-eslint": tseslint.plugin },',
    "    linterOptions: { noInlineConfig: true },",
    `    rules: ${rulesLiteral},`,
    "  },",
    "  {",
    '    files: ["**/*.{ts,tsx}"],',
    "    languageOptions: {",
    "      parser: tseslint.parser,",
    "      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },",
    "    },",
    "  },",
    "];",
    "",
  ].join("\n");
}

const rootEslintConfig = [
  'import tseslint from "typescript-eslint";',
  "export default [",
  "  {",
  '    files: ["**/*.{js,mjs,ts,tsx}"],',
  '    plugins: { "@typescript-eslint": tseslint.plugin },',
  "    linterOptions: { noInlineConfig: true },",
  `    rules: ${rulesLiteral},`,
  "  },",
  "  {",
  '    files: ["**/*.{ts,tsx}"],',
  "    languageOptions: {",
  "      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },",
  "    },",
  "  },",
  "];",
  "",
].join("\n");

const lockPackages = Object.fromEntries(
  Object.entries(toolVersions).map(([name, version]) => [`node_modules/${name}`, { version }]),
);
const baseManifest = {
  name: "quality-fixture",
  private: true,
  type: "module",
  workspaces: ["app"],
  scripts: {
    "format:check": "prettier --check .",
    "lint:python": "ruff check . --ignore-noqa",
    "format:check:python": "ruff format --check .",
    "lint:sql": "node scripts/ci/lint-sql.mjs",
    "lint:docker": "node scripts/lint-dockerfiles.mjs",
    lint: "npm run lint --workspace app",
    typecheck: "npm run typecheck --workspace app",
    test: "npm run test --workspace app",
    verify: "npm run lint && npm run typecheck && npm test",
    knip: "knip --no-suppressions --max-issues 0 --treat-config-hints-as-errors --treat-tag-hints-as-errors",
    "knip:strict":
      "knip --strict --no-suppressions --max-issues 0 --treat-config-hints-as-errors --treat-tag-hints-as-errors",
  },
  devDependencies: toolVersions,
};
const baseAppManifest = {
  name: "app",
  private: true,
  type: "module",
  scripts: {
    lint: "eslint . --max-warnings 0",
    typecheck: "tsc --noEmit -p tsconfig.json",
    test: "vitest run",
  },
};

try {
  git("init", "-q");
  git("config", "user.name", "QA");
  git("config", "user.email", "qa@example.test");
  write(".gitignore", "node_modules/\n");
  write("package.json", JSON.stringify(baseManifest, null, 2) + "\n");
  write(
    "package-lock.json",
    JSON.stringify(
      {
        name: "quality-fixture",
        lockfileVersion: 3,
        packages: { "": { name: "quality-fixture" }, ...lockPackages },
      },
      null,
      2,
    ) + "\n",
  );
  write("eslint.config.mjs", rootEslintConfig);
  write("knip.json", JSON.stringify({ workspaces: { ".": {}, app: {} } }, null, 2) + "\n");
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: requiredCompilerOptions, files: [] }, null, 2) + "\n",
  );
  write(".hadolint.yaml", "failure-threshold: style\n");
  write(".sqlfluff", "[sqlfluff]\ndialect = postgres\ntemplater = raw\nrules = all\n");
  write(
    "systems/ai-plane/ruff.toml",
    'line-length = 100\ntarget-version = "py313"\nselect = ["ALL"]\n',
  );
  write(
    "scripts/lint-dockerfiles.mjs",
    'import { spawnSync } from "node:child_process";\nexport const args = ["--disable-ignore-pragma", "--failure-threshold", "style"];\nvoid spawnSync;\n',
  );
  write("scripts/verify-comments.mjs", "process.exit(0);\n");
  write("scripts/ci/lint-sql.mjs", 'export const args = ["--disable-noqa"];\n');
  write("scripts/fixtures/knowledge/base.json", '{"ok":true}\n');
  write("app/package.json", JSON.stringify(baseAppManifest, null, 2) + "\n");
  write(
    "app/tsconfig.json",
    JSON.stringify(
      {
        extends: "../tsconfig.json",
        compilerOptions: { noEmit: true },
        include: ["src", "tests", "vitest.config.ts"],
      },
      null,
      2,
    ) + "\n",
  );
  write("app/eslint.config.mjs", appEslintConfig());
  write("app/vitest.config.ts", 'export default { test: { include: ["tests/**/*.test.ts"] } };\n');
  write("app/src/main.ts", "export const value = 1;\n");
  write("app/tests/main.test.ts", 'it("main", () => { expect(1).toBe(1); });\n');
  write("app/tests/removed.test.ts", 'it("hapus", () => { expect(1).toBe(1); });\n');
  write("app/src/main.module.ts", "export const notAClass = 1;\n");
  write("systems/ai-plane/tests/unit/test_app.py", "def test_app():\n    assert True\n");
  write("app/package.json", JSON.stringify(baseAppManifest, null, 2) + "\n");
  symlinkSync(join(actualRoot, "node_modules"), join(cwd, "node_modules"), "junction");
  const base = commit("base");

  reset(base);
  write("app/src/main.ts", "export const value = 2;\n");
  const clean = commit("ubah source");
  checkTrusted(base, clean, 0);
  checkPolicy(base, clean, 0);

  reset(base);
  write("app/tests/extra.test.ts", 'it("extra", () => { expect(2).toBe(2); });\n');
  const addTest = commit("tambah test");
  const routineTest = checkTrusted(base, addTest, 0);
  assert.match(routineTest.stdout, /Butuh tag admin: `false`/);
  assert.match(routineTest.stdout, /Jumlah tes/);
  checkPolicy(base, addTest, 0);

  reset(base);
  write("scripts/fixtures/knowledge/data-baru.json", '{"data":1}\n');
  const addFixture = commit("tambah fixture data");
  checkTrusted(base, addFixture, 0);
  checkPolicy(base, addFixture, 0);

  reset(base);
  write("Dockerfile", 'FROM node:22-alpine\nCMD ["node", "server.js"]\n');
  const docker = commit("tambah Dockerfile");
  const dockerRun = checkTrusted(base, docker, 0);
  assert.match(dockerRun.stdout, /Dampak luas/);
  checkPolicy(base, docker, 0);

  reset(base);
  write(
    "app/package.json",
    JSON.stringify({ ...baseAppManifest, dependencies: { "left-pad": "1.3.0" } }, null, 2) + "\n",
  );
  const dependency = commit("tambah dependensi");
  const dependencyRun = checkTrusted(base, dependency, 0);
  assert.match(dependencyRun.stdout, /Dampak luas/);

  reset(base);
  write(
    "package-lock.json",
    JSON.stringify(
      {
        name: "quality-fixture",
        lockfileVersion: 3,
        packages: {
          "": { name: "quality-fixture" },
          ...lockPackages,
          "node_modules/left-pad": { version: "1.3.0" },
        },
      },
      null,
      2,
    ) + "\n",
  );
  const ordinaryLock = commit("lock library biasa");
  const ordinaryLockRun = checkTrusted(base, ordinaryLock, 0);
  assert.match(ordinaryLockRun.stdout, /Dampak luas/);

  reset(base);
  write(".github/workflows/quality.yml", "name: quality\n");
  const workflow = commit("ubah workflow");
  checkTrusted(base, workflow, 1);
  tag(workflow);
  checkTrusted(base, workflow, 0);

  reset(base);
  write(
    "app/eslint.config.mjs",
    appEslintConfig().replace(
      '"@typescript-eslint/no-explicit-any": "error"',
      '"@typescript-eslint/no-explicit-any": "warn"',
    ),
  );
  const config = commit("lemahkan lint");
  checkTrusted(base, config, 1);
  tag(config);
  checkTrusted(base, config, 1);
  checkPolicy(base, config, 1);

  reset(base);
  write(
    "tsconfig.json",
    JSON.stringify({ ...requiredCompilerOptions, strict: false }, null, 2) + "\n",
  );
  const weakTs = commit("lemahkan tsconfig");
  checkTrusted(base, weakTs, 1);
  tag(weakTs);
  checkTrusted(base, weakTs, 1);

  reset(base);
  write(
    "app/package.json",
    JSON.stringify(
      { ...baseAppManifest, scripts: { ...baseAppManifest.scripts, lint: "eslint ." } },
      null,
      2,
    ) + "\n",
  );
  const weakLint = commit("lemahkan skrip lint");
  checkTrusted(base, weakLint, 1);
  tag(weakLint);
  checkTrusted(base, weakLint, 1);

  reset(base);
  write(
    "package.json",
    JSON.stringify(
      { ...baseManifest, scripts: { ...baseManifest.scripts, knip: "knip" } },
      null,
      2,
    ) + "\n",
  );
  const weakKnip = commit("lemahkan knip");
  checkTrusted(base, weakKnip, 1);
  tag(weakKnip);
  checkTrusted(base, weakKnip, 1);

  reset(base);
  remove("app/tests/main.test.ts");
  remove("app/tests/removed.test.ts");
  const missingSuite = commit("hapus suite tes");
  checkTrusted(base, missingSuite, 1);
  tag(missingSuite);
  checkTrusted(base, missingSuite, 1);

  reset(base);
  write(
    "app/tests/main.test.ts",
    'it("main", () => { expect(1).toBe(1); });\nit.only("only", () => {});\n',
  );
  const only = commit("tambah only");
  checkTrusted(base, only, 1);
  tag(only);
  checkTrusted(base, only, 1);

  reset(base);
  write("app/tests/main.test.ts", 'it.skip("main", () => { expect(1).toBe(1); });\n');
  const skip = commit("tambah skip");
  checkTrusted(base, skip, 1);
  tag(skip);
  checkTrusted(base, skip, 0);

  reset(base);
  write(
    "app/vitest.config.ts",
    'export default { test: { include: ["tests/**/*.test.ts"], exclude: ["tests/main.test.ts"] } };\n',
  );
  const filter = commit("lebarkan filter");
  checkTrusted(base, filter, 1);
  tag(filter);
  checkTrusted(base, filter, 0);

  reset(base);
  remove("app/tests/removed.test.ts");
  const deletedTestCandidate = commit("hapus satu tes");
  checkTrusted(base, deletedTestCandidate, 1);
  tag(deletedTestCandidate);
  checkTrusted(base, deletedTestCandidate, 0);
  checkPolicy(base, deletedTestCandidate, 0);

  reset(base);
  write(
    "package-lock.json",
    JSON.stringify(
      {
        name: "quality-fixture",
        lockfileVersion: 3,
        packages: {
          "": { name: "quality-fixture" },
          ...lockPackages,
          "node_modules/eslint": { version: "9.0.0" },
        },
      },
      null,
      2,
    ) + "\n",
  );
  const weakToolLock = commit("lemahkan resolusi alat");
  checkTrusted(base, weakToolLock, 1);
  tag(weakToolLock);
  checkTrusted(base, weakToolLock, 1);
  checkPolicy(base, weakToolLock, 1);

  reset(base);
  renameSync(join(cwd, "app/src/main.ts"), join(cwd, "app/src/renamed.ts"));
  const renamed = commit("rename source lintas berkas");
  checkTrusted(base, renamed, 0);
  checkPolicy(base, renamed, 0);

  reset(base);
  for (const [from, to] of [
    ["eslint.config.mjs", "eslint.config.ts"],
    ["app/eslint.config.mjs", "app/eslint.config.ts"],
    ["scripts/ci/lint-sql.mjs", "scripts/ci/lint-sql.ts"],
    ["scripts/lint-dockerfiles.mjs", "scripts/lint-dockerfiles.ts"],
    ["scripts/verify-comments.mjs", "scripts/verify-comments.ts"],
  ]) {
    renameSync(join(cwd, from), join(cwd, to));
  }
  write(
    "package.json",
    JSON.stringify(
      {
        ...baseManifest,
        scripts: Object.fromEntries(
          Object.entries(baseManifest.scripts).map(([key, value]) => [
            key,
            value.replace(/\.mjs\b/g, ".ts"),
          ]),
        ),
      },
      null,
      2,
    ) + "\n",
  );
  write(
    "tsconfig.json",
    JSON.stringify(
      {
        compilerOptions: requiredCompilerOptions,
        include: ["scripts/**/*.ts", "eslint.config.ts"],
        exclude: ["scripts/knowledge-verify-bplusd.ts"],
      },
      null,
      2,
    ) + "\n",
  );
  write("scripts/knowledge-verify-bplusd.ts", "export const knowledgeVerification = true;\n");
  write(
    "tsconfig.knowledge.json",
    JSON.stringify(
      {
        extends: "./tsconfig.json",
        compilerOptions: {
          ...requiredCompilerOptions,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
        include: ["scripts/knowledge-verify-bplusd.ts"],
        exclude: [],
      },
      null,
      2,
    ) + "\n",
  );
  write(
    "tsconfig.eslint.json",
    JSON.stringify(
      {
        extends: "./tsconfig.json",
        compilerOptions: requiredCompilerOptions,
        include: ["eslint.config.ts", "app/eslint.config.ts"],
      },
      null,
      2,
    ) + "\n",
  );
  write(
    "app/tsconfig.json",
    JSON.stringify(
      {
        extends: "../tsconfig.json",
        compilerOptions: { noEmit: true },
        include: ["src", "tests", "vitest.config.ts", "eslint.config.ts"],
      },
      null,
      2,
    ) + "\n",
  );
  const tsCandidate = commit("kandidat TypeScript");
  checkTrusted(base, tsCandidate, 1);
  checkPolicy(base, tsCandidate, 0);
  tag(tsCandidate);
  checkTrusted(base, tsCandidate, 0);
  checkPolicy(base, tsCandidate, 0);

  reset(base);
  renameSync(join(cwd, "app/eslint.config.mjs"), join(cwd, "app/eslint.config.ts"));
  write(
    "app/eslint.config.ts",
    appEslintConfig().replace(
      '"@typescript-eslint/no-explicit-any": "error"',
      '"@typescript-eslint/no-explicit-any": "warn"',
    ),
  );
  const weakTsConfig = commit("lemahkan lint TypeScript");
  checkTrusted(base, weakTsConfig, 1);
  tag(weakTsConfig);
  checkTrusted(base, weakTsConfig, 1);
  checkPolicy(base, weakTsConfig, 1);

  reset(base);
  remove("app/eslint.config.mjs");
  const removedConfig = commit("hapus konfigurasi ESLint");
  checkTrusted(base, removedConfig, 1);
  tag(removedConfig);
  checkTrusted(base, removedConfig, 1);

  console.log("Kebijakan kualitas menerima perubahan rutin dan menolak pelemahan");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
