import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  collectSuiteTests,
  collectTestInventory,
  compareTestInventory,
  extractTestEntries,
  parseVitestReport,
  validateVitestReport,
  validateVitestReportFile,
} from "./ci/test-inventory.ts";

function write(root: string, file: string, content: string): void {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function createRepo(): string {
  const root = mkdtempSync(path.join(tmpdir(), "ci-inventory-test-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  execFileSync("git", ["config", "user.name", "QA"], { cwd: root });
  execFileSync("git", ["config", "user.email", "qa@example.test"], { cwd: root });
  return root;
}

function commit(root: string, message: string): string {
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", message], { cwd: root });
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

interface ReportTest {
  path?: string[];
  title: string;
  status?: string;
}
interface ReportFile {
  file: string;
  status?: string;
  tests: ReportTest[];
}

function reportPayload(root: string, files: ReportFile[]) {
  return {
    success: true,
    testResults: files.map((entry) => ({
      name: path.join(root, entry.file),
      status: entry.status ?? "passed",
      assertionResults: entry.tests.map((item) => ({
        ancestorTitles: item.path ?? [],
        title: item.title,
        status: item.status ?? "passed",
      })),
    })),
  };
}

void test("ekstraksi ID tes memahami describe bersarang, each, template, dan mengabaikan komentar atau method lain", () => {
  const source = [
    "",
    'import { describe, it, test } from "vitest";',
    "const helper = { test(value: string) { return value; } };",
    'describe("outer", () => {',
    '  it("first", () => {});',
    '  describe("inner", () => {',
    '    it.each([1, 2])("case %s", () => {});',
    "  });",
    '  helper.test("not a test");',
    "});",
    "test(`top ${name}`, () => {});",
    "",
  ].join("\n");
  const entries = extractTestEntries(source, "sample.test.ts");
  assert.deepEqual(
    entries.map((entry) => ({ id: entry.id, dynamic: entry.dynamic })),
    [
      { id: "sample.test.ts::outer > first", dynamic: false },
      { id: "sample.test.ts::outer > inner > case %s", dynamic: true },
      { id: "sample.test.ts::top \u0000", dynamic: true },
    ],
  );
  assert.deepEqual(
    extractTestEntries("def test_satu():\n    pass\n", "tests/test_api.py").map(
      (entry) => entry.id,
    ),
    ["tests/test_api.py::test_satu"],
  );
  assert.deepEqual(
    extractTestEntries('@test "menjalankan skrip"\n', "tests/release.bats").map(
      (entry) => entry.id,
    ),
    ["tests/release.bats::menjalankan skrip"],
  );
});

void test("cakupan suite mengikuti skrip workspace, config include/exclude, dan argumen eksplisit", () => {
  const root = createRepo();
  try {
    const workspace = "systems/platform/api";
    write(
      root,
      `${workspace}/package.json`,
      JSON.stringify({
        name: "@fixture/api",
        scripts: {
          "test:unit": "vitest run --config vitest.config.ts",
          "test:integration": "node ../../../scripts/test-platform-database.ts",
          "test:explicit": "vitest run test/unit/satu.test.ts",
        },
      }),
    );
    write(
      root,
      `${workspace}/vitest.config.ts`,
      'export default { test: { include: ["test/unit/**/*.test.ts"], exclude: ["test/unit/skip/**"] } };\n',
    );
    write(
      root,
      `${workspace}/vitest.integration.config.ts`,
      'export default { test: { include: ["test/integration/**/*.test.ts"] } };\n',
    );
    write(
      root,
      `${workspace}/test/unit/satu.test.ts`,
      'import { it } from "vitest";\nit("satu", () => {});\n',
    );
    write(
      root,
      `${workspace}/test/unit/skip/dua.test.ts`,
      'import { it } from "vitest";\nit("dua", () => {});\n',
    );
    write(
      root,
      `${workspace}/test/integration/tiga.test.ts`,
      'import { it } from "vitest";\nit("tiga", () => {});\n',
    );
    commit(root, "fixture");
    const inventory = collectTestInventory(root, "WORKTREE");
    const unit = collectSuiteTests(root, workspace, "test:unit", "WORKTREE", inventory);
    assert.deepEqual(unit.files, [`${workspace}/test/unit/satu.test.ts`]);
    assert.deepEqual(
      unit.entries.map((entry) => entry.id),
      [`${workspace}/test/unit/satu.test.ts::satu`],
    );
    const integration = collectSuiteTests(
      root,
      workspace,
      "test:integration",
      "WORKTREE",
      inventory,
    );
    assert.deepEqual(integration.files, [`${workspace}/test/integration/tiga.test.ts`]);
    const explicit = collectSuiteTests(root, workspace, "test:explicit", "WORKTREE", inventory);
    assert.deepEqual(explicit.files, [`${workspace}/test/unit/satu.test.ts`]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("perbandingan inventaris membedakan ID bersarang dan menolak duplikasi, skip baru, serta only", () => {
  const root = createRepo();
  try {
    const file = "systems/platform/api/test/unit/sample.test.ts";
    write(
      root,
      file,
      'import { describe, it } from "vitest";\ndescribe("grup", () => {\n  it("sama", () => {});\n});\n',
    );
    const base = commit(root, "base");
    write(
      root,
      "systems/platform/api/test/unit/lain.test.ts",
      'import { it } from "vitest";\nit.skip("dilewati", () => {});\nit.only("fokus", () => {});\n',
    );
    write(
      root,
      file,
      'import { describe, it } from "vitest";\ndescribe("grup", () => {\n  it("sama", () => {});\n  it("sama", () => {});\n});\n',
    );
    const candidate = commit(root, "candidate");
    const report = compareTestInventory(root, base, candidate);
    assert.equal(report.duplicates.length, 1);
    assert.equal(report.duplicates[0]?.count, 2);
    assert.equal(report.newSkips.length > 0, true);
    assert.equal(report.only.length, 1);
    assert.equal(
      report.hardViolations.some((item) => item.includes("ID tes duplikat")),
      true,
    );
    assert.equal(
      report.hardViolations.some((item) => item.includes("Tes .only tidak diizinkan")),
      true,
    );
    assert.equal(report.policyReviewRequired, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("validasi laporan Vitest menerima ID dinamis yang terekspansi dan menolak ID hilang", () => {
  const root = path.resolve("/repo");
  const file = "systems/platform/api/test/unit/a.test.ts";
  const expected = {
    files: [file],
    entries: [
      {
        id: `${file}::grup > tetap`,
        file,
        path: ["grup"],
        title: "tetap",
        dynamic: false,
      },
      {
        id: `${file}::grup > kasus %s`,
        file,
        path: ["grup"],
        title: "kasus %s",
        dynamic: true,
      },
    ],
  };
  const valid = parseVitestReport(
    reportPayload(root, [
      {
        file,
        tests: [
          { path: ["grup"], title: "tetap" },
          { path: ["grup"], title: "kasus satu" },
          { path: ["grup"], title: "kasus dua" },
        ],
      },
    ]),
    root,
  );
  const passed = validateVitestReport(valid, expected, root);
  assert.equal(passed.ok, true);
  assert.equal(passed.summary.passed, 3);
  const missing = validateVitestReport(
    parseVitestReport(
      reportPayload(root, [{ file, tests: [{ path: ["grup"], title: "kasus satu" }] }]),
      root,
    ),
    expected,
    root,
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.missing.includes(`${file}::grup > tetap`), true);
  assert.equal(
    missing.violations.some((item) => item.includes("ID tes wajib hilang")),
    true,
  );
});

void test("validasi laporan Vitest menolak suite kosong, skip, duplikasi, kegagalan file, dan file di luar cakupan", () => {
  const root = path.resolve("/repo");
  const file = "systems/platform/api/test/unit/a.test.ts";
  const expected = {
    files: [file],
    entries: [
      { id: `${file}::satu`, file, path: [], title: "satu", dynamic: false },
      { id: `${file}::dua`, file, path: [], title: "dua", dynamic: false },
    ],
  };
  const empty = validateVitestReport(
    { success: true, testResults: [] },
    { files: [], entries: [] },
    root,
  );
  assert.equal(empty.ok, false);
  assert.equal(
    empty.violations.some((item) => item.includes("Suite wajib kosong")),
    true,
  );
  const skipped = validateVitestReport(
    parseVitestReport(
      reportPayload(root, [
        {
          file,
          tests: [
            { title: "satu", status: "skipped" },
            { title: "dua", status: "passed" },
          ],
        },
      ]),
      root,
    ),
    expected,
    root,
  );
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped.includes(`${file}::satu`), true);
  assert.equal(
    skipped.violations.some((item) => item.includes("Tes terlewat")),
    true,
  );
  const duplicate = validateVitestReport(
    parseVitestReport(
      reportPayload(root, [
        {
          file,
          tests: [{ title: "satu" }, { title: "satu" }, { title: "dua" }],
        },
      ]),
      root,
    ),
    expected,
    root,
  );
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.duplicates.length, 1);
  assert.equal(duplicate.duplicates[0]?.count, 2);
  assert.equal(
    duplicate.violations.some((item) => item.includes("ID tes duplikat")),
    true,
  );
  const emptyFile = validateVitestReport(
    parseVitestReport(
      reportPayload(root, [
        { file, tests: [] },
        {
          file: "systems/platform/api/test/unit/b.test.ts",
          tests: [{ title: "b" }],
        },
      ]),
      root,
    ),
    expected,
    root,
  );
  assert.equal(emptyFile.ok, false);
  assert.equal(
    emptyFile.violations.some((item) => item.includes("File tes kosong")),
    true,
  );
  assert.equal(
    emptyFile.violations.some((item) => item.includes("di luar cakupan suite")),
    true,
  );
  const failedFile = validateVitestReport(
    parseVitestReport(
      reportPayload(root, [
        {
          file,
          status: "failed",
          tests: [{ title: "satu", status: "failed" }, { title: "dua" }],
        },
      ]),
      root,
    ),
    expected,
    root,
  );
  assert.equal(failedFile.ok, false);
  assert.equal(failedFile.failed.includes(`${file}::satu`), true);
});

void test("validasi laporan dari berkas menolak berkas hilang, kosong, dan JSON tidak valid", () => {
  const root = createRepo();
  try {
    const expected = {
      files: ["tests/a.test.ts"],
      entries: [
        { id: "tests/a.test.ts::a", file: "tests/a.test.ts", path: [], title: "a", dynamic: false },
      ],
    };
    const missing = validateVitestReportFile(path.join(root, "missing.json"), expected, root);
    assert.equal(missing.ok, false);
    assert.equal(
      missing.violations.some((item) => item.includes("tidak ditemukan")),
      true,
    );
    const emptyPath = path.join(root, "empty.json");
    write(root, "empty.json", "");
    const empty = validateVitestReportFile(emptyPath, expected, root);
    assert.equal(empty.ok, false);
    assert.equal(
      empty.violations.some((item) => item.includes("kosong")),
      true,
    );
    const invalidPath = path.join(root, "invalid.json");
    write(root, "invalid.json", "{");
    assert.throws(() => validateVitestReportFile(invalidPath, expected, root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
