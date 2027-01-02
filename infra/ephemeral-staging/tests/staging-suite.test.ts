import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  assertRootlessDockerInfo,
  assertSuiteScriptInsideController,
  buildBaseEnvironment,
  buildComposeImageOverrideYaml,
  buildInspectionEnvironment,
  buildE2eEnvironment,
  parseE2eResultOutput,
  prepareTrustedMirrorDependencies,
  validateStagingComposeConfig,
  validateSuiteExecutionContext,
  validateTrustedControllerLayout,
  verifyE2eReport,
} from "../scripts/staging-suite.ts";
import {
  RUN_RESULT_MARKER,
  assertRequiredE2eCases,
  parsePlaywrightReporterPayload,
  sanitizeReportText,
} from "../../../e2e/synthetic/report.ts";
import { verifyRunEvidence } from "../scripts/verify-run-evidence.ts";
import {
  CORRELATION,
  SHA_A,
  SHA_B,
  cleanupDir,
  requiredChecksConfig,
  tempDir,
  validStagingEvidence,
} from "./helpers.ts";

interface E2eTest {
  title: string;
  status: string;
  durationMs: number;
}

interface E2eReport {
  mode: string;
  commitSha: string;
  runId: string;
  status: string;
  mockEvents: Record<string, unknown>;
  cleanup: { verified: boolean };
  tests: E2eTest[];
}

const e2eTests: E2eTest[] = [
  { title: "platform: admin MCP discovery", status: "passed", durationMs: 10 },
  { title: "PPID: chat request officer status", status: "passed", durationMs: 20 },
  { title: "Dukcapil dan DPMPTSP: formulir Dukcapil", status: "passed", durationMs: 30 },
  { title: "Dukcapil dan DPMPTSP: formulir DPMPTSP", status: "passed", durationMs: 40 },
  { title: "Knowledge dan AI: PDF MinerU LightRAG", status: "passed", durationMs: 50 },
  { title: "Firecrawl: halaman terkendali", status: "passed", durationMs: 60 },
  { title: "akses: lintas tenant ditolak", status: "passed", durationMs: 70 },
];

function e2eReport(overrides: Partial<E2eReport> = {}): E2eReport {
  return {
    mode: "external",
    commitSha: SHA_B,
    runId: "100-2",
    status: "passed",
    mockEvents: {},
    cleanup: { verified: true },
    tests: e2eTests,
    ...overrides,
  };
}

function suiteEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    STAGING_EXECUTION_RUNTIME: "supervisor-gpu-runtime",
    STAGING_ASSIGNMENT_DIGEST: "a".repeat(64),
    STAGING_RECEIVER_VM: "gemastik-jit-100-2-abc",
    STAGING_GPU_RUNTIME: "gemastik-gpu-100-2-def",
    GITHUB_RUN_ID: "100",
    GITHUB_RUN_ATTEMPT: "2",
    STAGING_RUN_KEY: "100-2",
    ...overrides,
  };
}

void test("suite menolak dieksekusi runner JIT dan mewajibkan konteks supervisor GPU terpisah", () => {
  const root = tempDir("gemastik-suite-context-");
  try {
    const controllerRoot = join(root, "controller");
    const candidateDir = join(root, "candidate");
    const runRoot = join(root, "run");
    mkdirSync(controllerRoot, { recursive: true });
    mkdirSync(candidateDir, { recursive: true });
    mkdirSync(runRoot, { recursive: true });
    const valid = validateSuiteExecutionContext({
      env: suiteEnv(),
      controllerRoot,
      candidateDir,
      runRoot,
    });
    assert.equal(valid.assignmentDigest, "a".repeat(64));
    assert.equal(valid.runKey, "100-2");
    const invalidEnvs = [
      suiteEnv({ STAGING_EXECUTION_RUNTIME: "github-actions-runner" }),
      suiteEnv({ STAGING_EXECUTION_RUNTIME: "" }),
      suiteEnv({ STAGING_ASSIGNMENT_DIGEST: "bukan-digest" }),
      suiteEnv({ STAGING_ASSIGNMENT_DIGEST: "" }),
      suiteEnv({ STAGING_GPU_RUNTIME: "gemastik-jit-100-2-abc" }),
      suiteEnv({ GEMASTIK_JIT_RECEIVER_VM: "1" }),
      suiteEnv({ RUNNER_NAME: "gemastik-ephemeral-100-2" }),
      suiteEnv({ RUNNER_TRACKING_ID: "tracking" }),
      suiteEnv({ GITHUB_ACTIONS: "true" }),
      suiteEnv({ STAGING_RUN_KEY: "100-1" }),
    ];
    for (const env of invalidEnvs) {
      assert.throws(
        () => validateSuiteExecutionContext({ env, controllerRoot, candidateDir, runRoot }),
        /suite|Suite|STAGING|runner|VM penerima|tidak boleh sama/i,
      );
    }
    assert.throws(
      () =>
        validateSuiteExecutionContext({
          env: suiteEnv(),
          controllerRoot,
          candidateDir: controllerRoot,
          runRoot,
        }),
      /terpisah/,
    );
    assert.throws(
      () =>
        validateSuiteExecutionContext({
          env: suiteEnv(),
          controllerRoot,
          candidateDir: join(controllerRoot, "candidate"),
          runRoot,
        }),
      /terpisah/,
    );
  } finally {
    cleanupDir(root);
  }
});

void test("environment dasar suite mempertahankan PATH proses meski runtime.env mencoba menimpa", () => {
  const root = tempDir("gemastik-suite-env-");
  try {
    const runRoot = join(root, "run");
    mkdirSync(runRoot, { recursive: true });
    const env = buildBaseEnvironment(
      { PATH: "/opt/node22.24.0/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
      { PATH: "/usr/bin", NPM_CONFIG_CACHE: join(runRoot, "npm-runtime") },
      runRoot,
    );
    assert.equal(env["PATH"], "/opt/node22.24.0/bin:/usr/bin:/bin");
    assert.equal(env["NPM_CONFIG_CACHE"], join(runRoot, "npm-runtime"));
    assert.equal(env["HOME"], join(runRoot, "home"));
  } finally {
    cleanupDir(root);
  }
});

void test("konteks inventaris inspeksi image terikat path, run, SHA, dan status", () => {
  const root = tempDir("gemastik-suite-inspect-");
  try {
    const stateRoot = join(root, "state");
    const runKey = "100-2";
    const candidateSha = "b".repeat(40);
    const runRoot = join(root, "runs", runKey);
    const inventoryFile = join(stateRoot, "runs", runKey, "inventory.json");
    mkdirSync(dirname(inventoryFile), { recursive: true });
    mkdirSync(runRoot, { recursive: true });
    writeJsonFile(inventoryFile, {
      schemaVersion: 1,
      runId: "100",
      runAttempt: "2",
      runKey,
      sha: candidateSha,
      status: "ready",
      paths: { inventoryFile, runRoot },
    });
    const env = {
      STAGING_INSPECTION_STATE_ROOT: stateRoot,
      STAGING_INSPECTION_INVENTORY_FILE: inventoryFile,
      STAGING_INSPECTION_RUN_KEY: runKey,
      STAGING_INSPECTION_CANDIDATE_SHA: candidateSha,
      STAGING_INSPECTION_RUN_ROOT: runRoot,
    };
    const valid = buildInspectionEnvironment({ env, runKey, candidateSha, runRoot });
    assert.equal(valid["STAGING_INSPECTION_INVENTORY_FILE"], inventoryFile);
    assert.throws(
      () =>
        buildInspectionEnvironment({
          env: { ...env, STAGING_INSPECTION_INVENTORY_FILE: join(root, "lain.json") },
          runKey,
          candidateSha,
          runRoot,
        }),
      /tidak sesuai run/,
    );
    assert.throws(
      () =>
        buildInspectionEnvironment({
          env: env,
          runKey,
          candidateSha: "c".repeat(40),
          runRoot,
        }),
      /tidak cocok dengan kandidat/,
    );
    assert.throws(
      () =>
        buildInspectionEnvironment({
          env: { ...env, STAGING_INSPECTION_STATE_ROOT: undefined },
          runKey,
          candidateSha,
          runRoot,
        }),
      /wajib memuat/,
    );
  } finally {
    cleanupDir(root);
  }
});

void test("suite menggunakan berkas pengendali tepercaya dan Docker rootless", () => {
  const root = tempDir("gemastik-suite-layout-");
  try {
    const controllerRoot = join(root, "controller");
    const files = [
      "scripts/ci/build-plan.ts",
      "scripts/ci/build-cache-inputs.ts",
      "scripts/ci/build-image.ts",
      "scripts/ci/inspect-image.ts",
      "scripts/ci/trivy-policy.ts",
      "scripts/ci/strict.ts",
      "scripts/ci/run-ai-plane.ts",
      "scripts/ci/patch-playwright-test.ts",
      "scripts/ephemeral-staging/cache.ts",
      "scripts/ephemeral-staging/oci-build-cache.ts",
      "scripts/ephemeral-staging/util.ts",
      "e2e/synthetic/run.ts",
      "e2e/synthetic/report.ts",
      "systems/ai-plane/release/verify-runtime-models.py",
      "infra/ephemeral-staging/config/required-staging-checks.json",
      "infra/ephemeral-staging/scripts/staging-suite.ts",
    ];
    for (const relative of files) {
      const file = join(controllerRoot, relative);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "// isi\n");
    }
    const layout = validateTrustedControllerLayout(controllerRoot);
    assert.equal(
      layout.files["scripts/ci/build-plan.ts"],
      join(controllerRoot, "scripts/ci/build-plan.ts"),
    );
    assert.doesNotThrow(() =>
      assertSuiteScriptInsideController(
        controllerRoot,
        join(controllerRoot, "infra/ephemeral-staging/scripts/staging-suite.ts"),
      ),
    );
    assert.throws(
      () => assertSuiteScriptInsideController(controllerRoot, join(root, "luar-suite.mjs")),
      /direktori pengendali/,
    );
    writeFileSync(join(controllerRoot, "scripts/ci/build-image.ts"), "// isi\n");
    if (process.platform !== "win32") {
      const symlinkTarget = join(root, "outside-staging-checks.json");
      writeFileSync(symlinkTarget, "{}");
      rmSync(join(controllerRoot, "infra/ephemeral-staging/config/required-staging-checks.json"));
      symlinkSync(
        symlinkTarget,
        join(controllerRoot, "infra/ephemeral-staging/config/required-staging-checks.json"),
      );
      assert.throws(() => validateTrustedControllerLayout(controllerRoot), /tidak boleh|reguler/);
      rmSync(join(controllerRoot, "infra/ephemeral-staging/config/required-staging-checks.json"));
      const outsideConfig = join(root, "outside-config");
      mkdirSync(outsideConfig, { recursive: true });
      writeFileSync(join(outsideConfig, "required-staging-checks.json"), "{}");
      rmSync(join(controllerRoot, "infra/ephemeral-staging/config"), { recursive: true });
      symlinkSync(outsideConfig, join(controllerRoot, "infra/ephemeral-staging/config"));
      assert.throws(() => validateTrustedControllerLayout(controllerRoot), /tidak boleh symlink/);
      rmSync(join(controllerRoot, "infra/ephemeral-staging/config"), { force: true });
      mkdirSync(join(controllerRoot, "infra/ephemeral-staging/config"), { recursive: true });
      writeFileSync(
        join(controllerRoot, "infra/ephemeral-staging/config/required-staging-checks.json"),
        "{}",
      );
    }
    assertRootlessDockerInfo("name=seccomp\nname=rootless\n");
    assert.throws(() => assertRootlessDockerInfo("name=seccomp\nname=userns\n"), /rootless/);
    cleanupDir(controllerRoot);
    mkdirSync(controllerRoot, { recursive: true });
    assert.throws(
      () => validateTrustedControllerLayout(controllerRoot),
      /Berkas pengendali tepercaya hilang/,
    );
  } finally {
    cleanupDir(root);
  }
});

void test("protokol hasil reporter E2E menolak nol tes, ganda, dan rahasia tersanitasi", () => {
  const payload = {
    harness: "playwright-reporter",
    status: "passed",
    tests: [{ title: "platform: admin MCP discovery", status: "passed", durationMs: 10 }],
    errors: [],
  };
  const parsed = parsePlaywrightReporterPayload([JSON.stringify(payload)]);
  assert.equal(parsed.tests.length, 1);
  assert.throws(() => parsePlaywrightReporterPayload([]), /tidak ditemukan/);
  assert.throws(
    () => parsePlaywrightReporterPayload([JSON.stringify(payload), JSON.stringify(payload)]),
    /ganda/,
  );
  assert.throws(
    () => parsePlaywrightReporterPayload([JSON.stringify({ ...payload, tests: [] })]),
    /nol tes/,
  );
  assert.throws(() => {
    assertRequiredE2eCases(parsed.tests);
  }, /wajib tidak ditemukan/);
  const output = `ringkasan\n${RUN_RESULT_MARKER}${JSON.stringify(e2eReport())}\n`;
  const result = parseE2eResultOutput(output);
  assert.ok(typeof result === "object" && result !== null);
  assert.doesNotThrow(() => {
    assertRequiredE2eCases(e2eTests);
  });
  assert.throws(() => parseE2eResultOutput("tanpa marker\n"), /tidak ditemukan/);
  assert.throws(() => parseE2eResultOutput(output + RUN_RESULT_MARKER + "{}\n"), /ganda/);
  const sanitized = sanitizeReportText(
    "password=rahasia-sekali Authorization: Bearer abc.def token=xyz",
    { maxLength: 200 },
  );
  assert.equal(sanitized.includes("rahasia-sekali"), false);
  assert.equal(sanitized.includes("abc.def"), false);
  assert.equal(sanitized.includes("xyz"), false);
});

void test("verifyE2eReport mengikat identitas external E2E ke run_id-run_attempt", () => {
  const requiredChecks = requiredChecksConfig().requiredChecks;
  const valid = verifyE2eReport(e2eReport(), requiredChecks, SHA_B, "100-2");
  assert.deepEqual(
    valid.map((entry) => entry.name),
    [
      "platform-admin-mcp-discovery-publish",
      "ppid-chat-request-officer-status",
      "dukcapil-form-submit-status-attachment",
      "dpmptsp-form-submit-status-attachment",
      "knowledge-pdf-mineru-lightrag-chat-gpu",
      "firecrawl-controlled-page-knowledge",
      "access-denied-cross-tenant-no-production-mutation",
    ],
  );
  assert.throws(
    () => verifyE2eReport(e2eReport({ runId: "100-1" }), requiredChecks, SHA_B, "100-2"),
    /Bukti E2E layanan nyata tidak cocok dengan kandidat dan run key/,
  );
  assert.throws(
    () => verifyE2eReport(e2eReport({ runId: "100" }), requiredChecks, SHA_B, "100-2"),
    /Bukti E2E layanan nyata tidak cocok dengan kandidat dan run key/,
  );
});

void test("override image mengikat service hasil build tanpa build ulang", () => {
  const yaml = buildComposeImageOverrideYaml(["platform-api", "platform-web", "platform-api"], {
    "platform-api": "gemastik-ci-platform-api:100-2-abc",
    "platform-web": "gemastik-ci-platform-web:100-2-def",
  });
  assert.ok(yaml.includes("  platform-api:"));
  assert.ok(yaml.includes('    image: "gemastik-ci-platform-api:100-2-abc"'));
  assert.ok(yaml.includes("    pull_policy: never"));
  assert.ok(yaml.includes("    build: !reset null"));
  assert.equal((yaml.match(/pull_policy:/g) ?? []).length, 2);
  assert.equal(buildComposeImageOverrideYaml(["platform-db"], { "platform-api": "x:1" }), "");
  assert.throws(
    () => buildComposeImageOverrideYaml(["platform-api"], { "platform-api": "bad image\n" }),
    /Referensi image tidak valid/,
  );
});

void test("environment E2E eksternal diturunkan dari runtime.env dan direktori kerja sementara", () => {
  const runRoot = tempDir("gemastik-suite-e2e-");
  const workDir = tempDir("gemastik-suite-e2e-work-");
  try {
    const runtimeEnv: Record<string, string> = {
      PLATFORM_WEB_PORT: "13000",
      PLATFORM_API_PORT: "14000",
      PPID_WEB_PORT: "15001",
      PPID_API_PORT: "14001",
      PPID_MCP_PORT: "14101",
      DUKCAPIL_API_PORT: "14002",
      DUKCAPIL_MCP_PORT: "14102",
      DPMPTSP_API_PORT: "14003",
      DPMPTSP_MCP_PORT: "14103",
      STAGING_OLLAMA_TAGS_URL: "http://127.0.0.1:11434/api/tags",
      PLATFORM_DB_PORT: "15432",
      POSTGRES_USER: "govagent",
      POSTGRES_PASSWORD: "sintetis-db",
      POSTGRES_DB: "platform_100-2",
      BOOTSTRAP_ADMIN_EMAIL: "admin@100-2.staging.invalid",
      BOOTSTRAP_ADMIN_PASSWORD: "sintetis-admin",
      BOOTSTRAP_ADMIN_NAME: "Staging Admin",
      PPID_ADMIN_USERNAME: "admin_100-2",
      PPID_ADMIN_PASSWORD: "sintetis-ppid",
      PPID_INTEGRATION_TOKEN: "integrasi-ppid",
      PPID_MCP_ACCESS_TOKEN: "mcp-ppid",
      DUKCAPIL_ADMIN_USERNAME: "admin_100-2",
      DUKCAPIL_ADMIN_PASSWORD: "sintetis-dukcapil",
      DUKCAPIL_INTEGRATION_TOKEN: "integrasi-dukcapil",
      DUKCAPIL_MCP_ACCESS_TOKEN: "mcp-dukcapil",
      DPMPTSP_ADMIN_USERNAME: "admin_100-2",
      DPMPTSP_ADMIN_PASSWORD: "sintetis-dpmptsp",
      DPMPTSP_INTEGRATION_TOKEN: "integrasi-dpmptsp",
      DPMPTSP_MCP_ACCESS_TOKEN: "mcp-dpmptsp",
    };
    const legacyReportDir = join(runRoot, "legacy-report");
    const env = buildE2eEnvironment({
      baseEnv: {
        E2E_CONTROLLED_PAGE_URL: "http://controlled.synthetic.test/berita-100-2",
        E2E_MOCK_AI_URL: "http://127.0.0.1:9999",
        E2E_REPORT_DIR: legacyReportDir,
      },
      runtimeEnv,
      runRoot,
      runKey: "100-2",
      workDir,
      imageTags: { "ppid-mcp-server": "gemastik-ci-ppid-mcp:100-2-abc" },
    });
    assert.equal(env["E2E_SYNTHETIC_EXTERNAL"], "1");
    assert.equal(env["E2E_SYNTHETIC_RUN_ID"], "100-2");
    assert.equal(env["E2E_PLATFORM_WEB_URL"], "http://127.0.0.1:13000");
    assert.equal(env["E2E_PPID_MCP_URL"], "http://127.0.0.1:14101");
    assert.equal(env["E2E_DB_PORT"], "15432");
    assert.equal(env["E2E_DB_PASSWORD"], "sintetis-db");
    assert.equal(env["E2E_PLATFORM_ADMIN_EMAIL"], "admin@100-2.staging.invalid");
    assert.equal(env["E2E_PPID_MCP_TOKEN"], "mcp-ppid");
    assert.equal(env["E2E_DPMPTSP_INTEGRATION_TOKEN"], "integrasi-dpmptsp");
    assert.equal(env["E2E_IMAGE_PPID_MCP_SERVER"], "gemastik-ci-ppid-mcp:100-2-abc");
    assert.equal(env["STAGING_OLLAMA_TAGS_URL"], "http://127.0.0.1:11434/api/tags");
    assert.equal(env["E2E_WORK_DIR"], workDir);
    assert.equal(env["E2E_STATE_FILE"], join(workDir, "state.json"));
    assert.equal(env["E2E_REPORT_DIR"], undefined);
    assert.equal(env["E2E_MOCK_AI_URL"], undefined);
    assert.equal(existsSync(join(runRoot, "evidence", "e2e")), false);
    assert.equal(existsSync(legacyReportDir), false);
    assert.ok((env["E2E_INSTITUTION_ADMIN_PASSWORD"] ?? "").length > 0);
  } finally {
    cleanupDir(runRoot);
    cleanupDir(workDir);
  }
});

void test("validasi compose suite mewajibkan Ollama host-only tanpa service lokal", () => {
  const runRoot = tempDir("gemastik-suite-compose-ollama-");
  try {
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            ollama: { image: "ollama/ollama:0.12.0" },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /ollama lokal tidak diizinkan/i);
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            "platform-api": {
              environment: { OLLAMA_BASE_URL: "http://ollama:11434" },
              extra_hosts: { "host.docker.internal": "192.0.2.10" },
              networks: { "staging-shared": null },
            },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /OLLAMA_BASE_URL=http:\/\/host\.docker\.internal:11434/);
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            "platform-api": {
              environment: { OLLAMA_BASE_URL: "http://host.docker.internal:11434" },
              extra_hosts: { "host.docker.internal": "192.0.2.10" },
              networks: { default: null, "staging-shared": null },
            },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /hanya memakai jaringan staging-shared/);
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            "platform-api": {
              environment: { ALLOW_LOCAL_WEBHOOKS: "true" },
              networks: { "staging-shared": null },
            },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /tidak boleh memakai ALLOW_LOCAL_WEBHOOKS/);
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            "platform-api": {
              environment: { OLLAMA_BASE_URL: "http://host.docker.internal:11434" },
              extra_hosts: { "host.docker.internal": "host-gateway" },
            },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /host-gateway/);
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            "platform-api": {
              environment: { AI_PLANE_OLLAMA_URL: "http://host.docker.internal:11434" },
            },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /memetakan host\.docker\.internal/);
    validateStagingComposeConfig(
      {
        name: "gemastik-100-2",
        services: {
          "platform-api": {
            environment: { OLLAMA_BASE_URL: "http://host.docker.internal:11434" },
            extra_hosts: { "host.docker.internal": "192.0.2.10" },
            networks: { "staging-shared": null },
          },
          "lightrag-adapter": {
            environment: { AI_PLANE_OLLAMA_URL: "http://host.docker.internal:11434" },
            extra_hosts: ["host.docker.internal=192.0.2.10"],
            networks: { "staging-shared": null },
          },
          "firecrawl-api": {
            environment: { ALLOW_LOCAL_WEBHOOKS: "true" },
            networks: { "staging-shared": null },
          },
          "firecrawl-playwright": {
            environment: { ALLOW_LOCAL_WEBHOOKS: "true" },
            networks: { "staging-shared": null },
          },
          "staging-controlled-page": {
            networks: {
              "staging-shared": { aliases: ["staging-controlled-page.synthetic.test"] },
            },
          },
        },
      },
      { runRoot, approvedReadOnlyCacheRoots: [] },
    );
  } finally {
    cleanupDir(runRoot);
  }
});

void test("validasi compose suite menolak socket host, privileged, dan mount produksi", () => {
  const runRoot = tempDir("gemastik-suite-compose-");
  try {
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            app: { privileged: true },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /privileged/);
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            app: {
              volumes: [
                {
                  type: "bind",
                  source: "/var/run/docker.sock",
                  target: "/var/run/docker.sock",
                  read_only: true,
                },
              ],
            },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: [] },
      );
    }, /jalur terlarang/);
    assert.throws(() => {
      validateStagingComposeConfig(
        {
          name: "gemastik-100-2",
          services: {
            app: {
              volumes: [
                {
                  type: "bind",
                  source: "/mnt/model-storage/production/data",
                  target: "/data",
                  read_only: true,
                },
              ],
            },
          },
        },
        { runRoot, approvedReadOnlyCacheRoots: ["/mnt/model-storage"] },
      );
    }, /produksi/);
  } finally {
    cleanupDir(runRoot);
  }
});

function writeJsonFile(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function packageVersion(file: string): unknown {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  return typeof parsed === "object" && parsed !== null && "version" in parsed
    ? parsed.version
    : null;
}

function mirrorDependencyFixture(root: string): {
  controllerRoot: string;
  mirrorRoot: string;
  writeControllerLock: () => void;
} {
  const controllerRoot = join(root, "controller");
  const mirrorRoot = join(root, "mirror");
  const directoryLink = process.platform === "win32" ? "junction" : "dir";
  writeJsonFile(join(controllerRoot, "package.json"), {
    name: "fixture-root",
    private: true,
    workspaces: ["packages/a", "systems/x/mcp"],
  });
  writeJsonFile(join(controllerRoot, "node_modules", "ajv", "package.json"), {
    name: "ajv",
    version: "6.15.1",
  });
  writeJsonFile(join(controllerRoot, "packages", "a", "package.json"), {
    name: "@gemastik/a",
    version: "0.1.0",
  });
  writeJsonFile(join(controllerRoot, "systems", "x", "mcp", "package.json"), {
    name: "@gemastik/mcp",
    version: "0.1.0",
  });
  writeJsonFile(
    join(controllerRoot, "systems", "x", "mcp", "node_modules", "ajv", "package.json"),
    { name: "ajv", version: "8.20.0" },
  );
  const controllerScope = join(controllerRoot, "node_modules", "@gemastik");
  mkdirSync(controllerScope, { recursive: true });
  symlinkSync(join(controllerRoot, "packages", "a"), join(controllerScope, "a"), directoryLink);
  symlinkSync(
    join(controllerRoot, "systems", "x", "mcp"),
    join(controllerScope, "mcp"),
    directoryLink,
  );
  writeJsonFile(join(mirrorRoot, "packages", "a", "package.json"), {
    name: "@gemastik/a",
    version: "0.2.0",
  });
  writeJsonFile(join(mirrorRoot, "systems", "x", "mcp", "package.json"), {
    name: "@gemastik/mcp",
    version: "0.2.0",
  });
  const writeControllerLock = (): void => {
    writeJsonFile(join(controllerRoot, "package-lock.json"), {
      name: "fixture-root",
      lockfileVersion: 3,
      packages: {
        "": { name: "fixture-root", workspaces: ["packages/a", "systems/x/mcp"] },
        "node_modules/ajv": { version: "6.15.1" },
        "node_modules/@gemastik/a": { resolved: "packages/a", link: true },
        "node_modules/@gemastik/mcp": { resolved: "systems/x/mcp", link: true },
        "systems/x/mcp/node_modules/ajv": { version: "8.20.0" },
      },
    });
  };
  writeControllerLock();
  return { controllerRoot, mirrorRoot, writeControllerLock };
}

void test("mirror kandidat memakai dependency M dan workspace link kandidat S", () => {
  const root = tempDir("gemastik-mirror-deps-");
  try {
    const { controllerRoot, mirrorRoot } = mirrorDependencyFixture(root);
    prepareTrustedMirrorDependencies({ controllerRoot, mirrorRoot });
    assert.equal(
      realpathSync(join(mirrorRoot, "node_modules", "ajv")),
      realpathSync(join(controllerRoot, "node_modules", "ajv")),
    );
    assert.equal(packageVersion(join(mirrorRoot, "node_modules", "ajv", "package.json")), "6.15.1");
    assert.equal(
      realpathSync(join(mirrorRoot, "systems", "x", "mcp", "node_modules", "ajv")),
      realpathSync(join(controllerRoot, "systems", "x", "mcp", "node_modules", "ajv")),
    );
    assert.equal(
      packageVersion(
        join(mirrorRoot, "systems", "x", "mcp", "node_modules", "ajv", "package.json"),
      ),
      "8.20.0",
    );
    assert.equal(
      realpathSync(join(mirrorRoot, "node_modules", "@gemastik", "mcp")),
      realpathSync(join(mirrorRoot, "systems", "x", "mcp")),
    );
    assert.equal(
      realpathSync(join(controllerRoot, "node_modules", "@gemastik", "mcp")),
      realpathSync(join(controllerRoot, "systems", "x", "mcp")),
    );
    assert.ok(existsSync(join(mirrorRoot, "packages", "a", "package.json")));
  } finally {
    cleanupDir(root);
  }
});

void test("mirror kandidat gagal tertutup saat dependency pengendali tidak lengkap atau berbeda", () => {
  const root = tempDir("gemastik-mirror-deps-invalid-");
  try {
    const mismatch = mirrorDependencyFixture(join(root, "mismatch"));
    writeJsonFile(
      join(mismatch.controllerRoot, "systems", "x", "mcp", "node_modules", "ajv", "package.json"),
      { name: "ajv", version: "8.19.0" },
    );
    assert.throws(() => {
      prepareTrustedMirrorDependencies({
        controllerRoot: mismatch.controllerRoot,
        mirrorRoot: mismatch.mirrorRoot,
      });
    }, /systems\/x\/mcp\/node_modules\/ajv versi 8\.19\.0 bukan 8\.20\.0/);

    const missing = mirrorDependencyFixture(join(root, "missing"));
    rmSync(join(missing.controllerRoot, "systems", "x", "mcp", "node_modules"), {
      recursive: true,
      force: true,
    });
    assert.throws(() => {
      prepareTrustedMirrorDependencies({
        controllerRoot: missing.controllerRoot,
        mirrorRoot: missing.mirrorRoot,
      });
    }, /tidak terpasang/);

    const absentWorkspace = mirrorDependencyFixture(join(root, "absent"));
    rmSync(join(absentWorkspace.mirrorRoot, "systems", "x", "mcp"), {
      recursive: true,
      force: true,
    });
    assert.throws(() => {
      prepareTrustedMirrorDependencies({
        controllerRoot: absentWorkspace.controllerRoot,
        mirrorRoot: absentWorkspace.mirrorRoot,
      });
    }, /Workspace kandidat untuk node_modules\/@gemastik\/mcp tidak ditemukan/);
  } finally {
    cleanupDir(root);
  }
});

void test("target build dan seluruh pemeriksaan staging tetap wajib", () => {
  const dir = tempDir("gemastik-e2e-");
  try {
    const requiredChecks = requiredChecksConfig().requiredChecks;
    assert.throws(
      () =>
        verifyE2eReport(
          e2eReport({ tests: e2eTests.filter((entry) => !entry.title.startsWith("Firecrawl:")) }),
          requiredChecks,
          SHA_B,
          "100-2",
        ),
      /Test E2E wajib tidak ditemukan: firecrawl-controlled-page-knowledge/,
    );
    for (const failureStatus of ["failed", "timedOut", "interrupted"]) {
      assert.throws(
        () =>
          verifyE2eReport(
            e2eReport({
              tests: e2eTests.map((entry, index) =>
                index === 0 ? { ...entry, status: failureStatus } : entry,
              ),
            }),
            requiredChecks,
            SHA_B,
            "100-2",
          ),
        /Test E2E tidak lulus/,
      );
    }
    assert.throws(
      () => verifyE2eReport(e2eReport({ tests: [] }), requiredChecks, SHA_B, "100-2"),
      /Daftar test E2E kosong/,
    );
    assert.throws(
      () =>
        verifyE2eReport(
          e2eReport({ cleanup: { verified: false } }),
          requiredChecks,
          SHA_B,
          "100-2",
        ),
      /Cleanup E2E tidak terverifikasi/,
    );
    const expected = {
      candidateSha: SHA_B,
      expectedMainSha: SHA_A,
      correlationId: CORRELATION,
      runId: 100,
      runAttempt: 1,
      mode: "warm",
    };
    const config = requiredChecksConfig();
    const firstBuild = validStagingEvidence().build.actual[0];
    assert.ok(firstBuild);
    assert.throws(
      () =>
        verifyRunEvidence(
          validStagingEvidence({
            build: {
              expectedTargets: ["target-a", "target-b"],
              actual: [firstBuild],
            },
          }),
          expected,
          config,
        ),
      /Target build hilang/,
    );
    assert.throws(
      () =>
        verifyRunEvidence(
          validStagingEvidence({
            checks: validStagingEvidence().checks.filter(
              (entry) => entry.name !== "test:ppid-cross-plane",
            ),
          }),
          expected,
          config,
        ),
      /Pemeriksaan wajib hilang: test:ppid-cross-plane/,
    );
  } finally {
    cleanupDir(dir);
  }
});
