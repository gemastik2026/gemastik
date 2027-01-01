import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import { z } from "zod";

import {
  evaluateTrivyReport,
  parseBaseImageReference,
  resolveBaseImageReference,
  resolveDockerSocketPath,
  runTrivyScan,
  validateBaseImageReference,
  validateReportShape,
  type ReportedFinding,
  type TrivyEvaluationResult,
  type TrivyOptions,
  type VendorFalsePositiveFinding,
} from "./ci/trivy-policy.ts";
import { deriveBuildPlan } from "./ci/build-plan.ts";

const IMAGE =
  "gemastik-ci-systems-platform-web-Dockerfile-production-linux-amd64:7f2690c1c87449a5a0941758e8c3dcfda09f4d5f";
const IMAGE_ID = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const BASE_REF =
  "node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e";
const BASE_IMAGE_ID = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const BASE_DIGEST = "sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e";
const TARGET = "systems/platform/web/Dockerfile#production";
const PLATFORM = "linux/amd64";

interface Vulnerability {
  VulnerabilityID: string;
  PkgName?: string;
  InstalledVersion?: string;
  FixedVersion?: string;
  Status?: string;
  Severity?: string;
  Title?: string;
}
interface Misconfiguration {
  ID?: string;
  AVDID?: string;
  Severity?: string;
  Title?: string;
  Message?: string;
  CauseMetadata?: { StartLine?: number };
}
interface Secret {
  RuleID: string;
  Category?: string;
  Severity?: string;
  Title?: string;
  StartLine?: number;
  EndLine?: number;
  Match?: string;
  Offset?: number;
}
interface ReportResult {
  Target: string;
  Class?: string;
  Type?: string;
  Vulnerabilities?: Vulnerability[];
  Misconfigurations?: Misconfiguration[];
  Secrets?: Secret[];
}
interface ReportMetadata {
  ImageID?: string;
  RepoTags?: string[];
  RepoDigests?: string[];
  OS?: string | { EOSL?: boolean };
  Architecture?: string;
}
interface TestReport {
  SchemaVersion: number;
  ArtifactName: string;
  ArtifactType: string;
  Metadata: ReportMetadata;
  Results: ReportResult[];
}

function resultAt(report: TestReport, index: number): ReportResult {
  const result = report.Results[index];
  assert.ok(result);
  return result;
}
function firstVulnerability(report: TestReport): Vulnerability {
  const vulnerabilities = resultAt(report, 0).Vulnerabilities;
  assert.ok(vulnerabilities);
  const vulnerability = vulnerabilities[0];
  assert.ok(vulnerability);
  return vulnerability;
}
function firstBlocker(result: TrivyEvaluationResult): ReportedFinding {
  const blocker = result.summary.remainingBlockers[0];
  assert.ok(blocker);
  return blocker;
}
function firstVendorFalsePositive(result: TrivyEvaluationResult): VendorFalsePositiveFinding {
  const finding = result.summary.vendorFalsePositives[0];
  assert.ok(finding);
  return finding;
}

function reportWith(overrides: Partial<TestReport> = {}): TestReport {
  return {
    SchemaVersion: overrides.SchemaVersion ?? 2,
    ArtifactName: overrides.ArtifactName ?? IMAGE,
    ArtifactType: overrides.ArtifactType ?? "container_image",
    Metadata: overrides.Metadata ?? {
      ImageID: IMAGE_ID,
      RepoTags: [IMAGE],
      OS: "debian",
      Architecture: "amd64",
    },
    Results: overrides.Results ?? [
      {
        Target: "debian 12.8",
        Class: "os-pkgs",
        Type: "debian",
        Vulnerabilities: [
          {
            VulnerabilityID: "CVE-2026-0001",
            PkgName: "contoh-paket",
            InstalledVersion: "1.2.3-1",
            FixedVersion: "",
            Status: "affected",
            Severity: "HIGH",
            Title: "Contoh kerentanan tanpa perbaikan",
          },
        ],
      },
    ],
  };
}

function baseReportWith(overrides: Partial<TestReport> = {}): TestReport {
  return {
    SchemaVersion: overrides.SchemaVersion ?? 2,
    ArtifactName: overrides.ArtifactName ?? BASE_REF,
    ArtifactType: overrides.ArtifactType ?? "container_image",
    Metadata: overrides.Metadata ?? {
      ImageID: BASE_IMAGE_ID,
      RepoTags: ["node:22.24.0-bookworm-slim"],
      RepoDigests: [`node@${BASE_DIGEST}`],
      OS: "debian",
      Architecture: "amd64",
    },
    Results: overrides.Results ?? [
      {
        Target: `node:22.24.0-bookworm-slim@${BASE_DIGEST} (debian 12.8)`,
        Class: "os-pkgs",
        Type: "debian",
        Vulnerabilities: [
          {
            VulnerabilityID: "CVE-2026-0001",
            PkgName: "contoh-paket",
            InstalledVersion: "1.2.3-1",
            FixedVersion: "1.2.4-1",
            Status: "affected",
            Severity: "HIGH",
            Title: "Contoh kerentanan bawaan image dasar",
          },
        ],
      },
    ],
  };
}

function options(overrides: Partial<TrivyOptions> = {}): TrivyOptions {
  return {
    expectedImage: IMAGE,
    expectedImageId: IMAGE_ID,
    target: TARGET,
    platform: PLATFORM,
    ...overrides,
  };
}

function baseOptions(overrides: Partial<TrivyOptions> = {}): TrivyOptions {
  return options({ baseImage: BASE_REF, baseReport: baseReportWith(), ...overrides });
}

void test("Socket Docker Trivy mengikuti DOCKER_HOST Unix tanpa membuka TCP", () => {
  assert.equal(resolveDockerSocketPath({}), "/var/run/docker.sock");
  assert.equal(
    resolveDockerSocketPath({ DOCKER_HOST: "unix:///run/user/1007/docker.sock" }),
    "/run/user/1007/docker.sock",
  );
  assert.throws(
    () => resolveDockerSocketPath({ DOCKER_HOST: "tcp://127.0.0.1:2375" }),
    /socket Unix/,
  );
  assert.throws(
    () => resolveDockerSocketPath({ DOCKER_HOST: "unix:///run/user/1007/docker.sock\n" }),
    /Path socket Docker/,
  );
});

void test(
  "runTrivyScan mempertahankan ownership direktori report dan cache rootless",
  { skip: process.platform === "win32" },
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), "trivy-scan-"));
    const previousEnv = {
      DOCKER_HOST: process.env["DOCKER_HOST"],
      TRIVY_CACHE_DIR: process.env["TRIVY_CACHE_DIR"],
      PATH: process.env["PATH"],
    };
    const server = createServer();
    try {
      const socketPath = path.join(root, "docker.sock");
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
      });
      const fakeBin = path.join(root, "bin");
      mkdirSync(fakeBin, { recursive: true });
      const fakeDocker = path.join(fakeBin, "docker");
      writeFileSync(
        fakeDocker,
        [
          "#!/bin/sh",
          "prev=''",
          'for arg in "$@"; do',
          '  if [ "$prev" = "-v" ]; then',
          '    case "$arg" in',
          '      *:/work) dir="${arg%:/work}"; printf \'%s\' \'{"SchemaVersion":2,"ArtifactName":"img","ArtifactType":"container_image","Metadata":{},"Results":[]}\' > "$dir/report.json";;',
          '      *:/trivy-cache) cdir="${arg%:/trivy-cache}"; printf \'cache\' > "$cdir/cache-marker";;',
          "    esac",
          "  fi",
          '  prev="$arg"',
          "done",
          "exit 0",
          "",
        ].join("\n"),
      );
      chmodSync(fakeDocker, 0o755);
      const cacheDir = path.join(root, "cache");
      mkdirSync(cacheDir, { mode: 0o700 });
      process.env["DOCKER_HOST"] = `unix://${socketPath}`;
      process.env["TRIVY_CACHE_DIR"] = cacheDir;
      process.env["PATH"] = `${fakeBin}:${previousEnv.PATH ?? "/usr/bin:/bin"}`;
      const ids = [process.getuid?.(), process.getgid?.()];
      const scan = runTrivyScan({ image: IMAGE });
      const reportDir = path.dirname(scan.reportPath);
      assert.equal(existsSync(scan.reportPath), true);
      assert.equal(statSync(reportDir).mode & 0o777, 0o700);
      assert.equal(statSync(cacheDir).mode & 0o777, 0o700);
      assert.equal(existsSync(path.join(cacheDir, "cache-marker")), true);
      if (ids[0] !== undefined && ids[1] !== undefined) {
        assert.equal(statSync(reportDir).uid, ids[0]);
        assert.equal(statSync(reportDir).gid, ids[1]);
        assert.equal(statSync(cacheDir).uid, ids[0]);
        assert.equal(statSync(cacheDir).gid, ids[1]);
      }
      assert.match(readFileSync(scan.reportPath, "utf8"), /"SchemaVersion":2/);
      scan.cleanup();
      assert.equal(existsSync(reportDir), false);
    } finally {
      if (previousEnv.DOCKER_HOST === undefined) delete process.env["DOCKER_HOST"];
      else process.env["DOCKER_HOST"] = previousEnv.DOCKER_HOST;
      if (previousEnv.TRIVY_CACHE_DIR === undefined) delete process.env["TRIVY_CACHE_DIR"];
      else process.env["TRIVY_CACHE_DIR"] = previousEnv.TRIVY_CACHE_DIR;
      if (previousEnv.PATH === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousEnv.PATH;
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      rmSync(root, { recursive: true, force: true });
    }
  },
);

for (const status of ["affected", "will_not_fix", "fix_deferred"]) {
  void test("kerentanan tanpa perbaikan dilaporkan untuk " + status, () => {
    const report = reportWith();
    const vuln = firstVulnerability(report);
    delete vuln.FixedVersion;
    vuln.Status = status;
    vuln.Severity = "CRITICAL";
    const result = evaluateTrivyReport(report, options());
    assert.equal(result.ok, true);
    assert.equal(result.summary.unfixed.length, 1);
    assert.equal(result.summary.unfixed[0]?.id, vuln.VulnerabilityID);
  });
}

void test("perbaikan baru langsung memblokir tanpa mengubah kebijakan", () => {
  const report = reportWith();
  const vulns = resultAt(report, 0).Vulnerabilities;
  assert.ok(vulns);
  vulns.push({
    ...vulns[0],
    VulnerabilityID: "CVE-2026-9999",
    FixedVersion: "2.0.0",
    Severity: "LOW",
  });
  const result = evaluateTrivyReport(report, options());
  assert.equal(result.ok, false);
  assert.equal(result.summary.totalFindings, 2);
  assert.equal(result.summary.unfixed.length, 1);
  assert.equal(result.summary.blockers, 1);
  assert.equal(firstBlocker(result).id, "CVE-2026-9999");
});

void test("kerentanan bawaan image dasar nonblokir walau perbaikan tersedia", () => {
  const report = reportWith();
  firstVulnerability(report).FixedVersion = "1.2.4-1";
  const result = evaluateTrivyReport(report, baseOptions());
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.summary.totalFindings, 1);
  assert.equal(result.summary.baseInherited.length, 1);
  assert.equal(result.summary.baseInherited[0]?.id, "CVE-2026-0001");
  assert.equal(result.summary.blockers, 0);
});

void test("perbaikan pada paket yang ditambahkan aplikasi tetap memblokir", () => {
  const report = reportWith();
  firstVulnerability(report).FixedVersion = "1.2.4-1";
  const vulns = resultAt(report, 0).Vulnerabilities;
  assert.ok(vulns);
  vulns.push({
    VulnerabilityID: "CVE-2026-APP1",
    PkgName: "paket-aplikasi",
    InstalledVersion: "3.0.0",
    FixedVersion: "3.0.1",
    Severity: "HIGH",
    Status: "affected",
  });
  const result = evaluateTrivyReport(report, baseOptions());
  assert.equal(result.ok, false);
  assert.equal(result.summary.baseInherited.length, 1);
  assert.equal(result.summary.blockers, 1);
  assert.equal(firstBlocker(result).id, "CVE-2026-APP1");
  assert.match(firstBlocker(result).reason, /perbaikan tersedia/);
});

void test("rahasia dan salah konfigurasi bawaan image dasar dicatat nonblokir", () => {
  const base = baseReportWith();
  base.Results.push({
    Target: "opt/vendor/chart/values.yaml",
    Class: "config",
    Type: "helm",
    Misconfigurations: [
      {
        ID: "DS002",
        AVDID: "AVD-KSV-0002",
        Severity: "HIGH",
        Title: "Contoh salah konfigurasi vendor",
        Message: "Nilai bawaan vendor",
        CauseMetadata: { StartLine: 4 },
      },
    ],
    Secrets: [
      {
        RuleID: "generic-api-key",
        Severity: "HIGH",
        Title: "Contoh rahasia vendor",
        StartLine: 8,
        EndLine: 8,
      },
    ],
  });
  const baseAdded = resultAt(base, 1);
  assert.ok(baseAdded.Misconfigurations);
  assert.ok(baseAdded.Secrets);
  const report = reportWith();
  firstVulnerability(report).FixedVersion = "1.2.4-1";
  report.Results.push({
    Target: "opt/vendor/chart/values.yaml",
    Class: "config",
    Type: "helm",
    Misconfigurations: structuredClone(baseAdded.Misconfigurations),
    Secrets: structuredClone(baseAdded.Secrets),
  });
  const inherited = evaluateTrivyReport(report, baseOptions({ baseReport: base }));
  assert.equal(inherited.ok, true, inherited.errors.join("; "));
  assert.equal(inherited.summary.baseInherited.length, 3);

  const addedSecrets = resultAt(report, 1).Secrets;
  assert.ok(addedSecrets);
  addedSecrets.push({
    RuleID: "generic-api-key",
    Severity: "HIGH",
    Title: "Rahasia dari kode aplikasi",
    StartLine: 12,
    EndLine: 12,
  });
  const blocked = evaluateTrivyReport(report, baseOptions({ baseReport: base }));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.summary.baseInherited.length, 3);
  assert.equal(blocked.summary.blockers, 1);
  assert.match(firstBlocker(blocked).reason, /rahasia selalu memblokir/);
});

void test("referensi base image wajib tag versi spesifik dan digest sha256", () => {
  assert.deepEqual(validateBaseImageReference(BASE_REF), []);
  assert.match(validateBaseImageReference("node:22.24.0-bookworm-slim").join("; "), /digest/);
  assert.match(
    validateBaseImageReference("node:latest@sha256:" + "a".repeat(64)).join("; "),
    /tag versi/,
  );
  assert.match(validateBaseImageReference("node:22.24.0@sha256:abc").join("; "), /Digest/);
  const parsed = parseBaseImageReference(BASE_REF);
  assert.equal(parsed.name, "node");
  assert.equal(parsed.tag, "22.24.0-bookworm-slim");
  assert.equal(parsed.digest, BASE_DIGEST);
});

void test("resolusi base image mengikuti tahap target dan rantai alias Dockerfile", () => {
  const dockerfile = [
    `FROM node:22.24.0-bookworm-slim@${BASE_DIGEST} AS base`,
    "FROM base AS build",
    "FROM base AS production",
  ].join("\n");
  assert.equal(
    resolveBaseImageReference(dockerfile, "production"),
    `node:22.24.0-bookworm-slim@${BASE_DIGEST}`,
  );
  assert.equal(
    resolveBaseImageReference(dockerfile, ""),
    `node:22.24.0-bookworm-slim@${BASE_DIGEST}`,
  );
  assert.throws(() => resolveBaseImageReference("FROM node:22 AS production", "production"));
});

void test("semua target build memakai base image tag versi spesifik dan digest", () => {
  const plan = deriveBuildPlan({ root: process.cwd() });
  assert.equal(plan.ok, true, plan.failures.join("; "));
  for (const target of plan.targets) {
    const source = readFileSync(target.dockerfile, "utf8");
    const reference = resolveBaseImageReference(source, target.target || "");
    assert.deepEqual(validateBaseImageReference(reference), [], target.id);
  }
  const lock = z
    .object({ dockerImages: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync("systems/ai-plane/models.lock.json", "utf8")));
  for (const dockerfile of [
    "systems/ai-plane/adapter.Dockerfile",
    "systems/ai-plane/mineru/Dockerfile",
    "systems/ai-plane/postgres/Dockerfile",
  ]) {
    const parsed = parseBaseImageReference(
      resolveBaseImageReference(readFileSync(dockerfile, "utf8"), ""),
    );
    assert.equal(lock.dockerImages[`${parsed.name}:${parsed.tag}`], parsed.digest, dockerfile);
  }
});

void test("sistem operasi kedaluwarsa dan status tidak jelas memblokir", () => {
  const report = reportWith();
  for (const status of ["fixed", "unknown", ""]) {
    firstVulnerability(report).Status = status;
    assert.equal(evaluateTrivyReport(report, options()).ok, false);
  }
  assert.equal(
    evaluateTrivyReport(
      reportWith({ Metadata: { ImageID: IMAGE_ID, OS: { EOSL: true } } }),
      options(),
    ).ok,
    false,
  );
});

void test("pemindaian filesystem mengikuti kebijakan kerentanan yang sama", () => {
  const report = reportWith({ ArtifactType: "repository", ArtifactName: "." });
  const fs = { target: "filesystem", scope: "fs" };
  assert.equal(evaluateTrivyReport(report, fs).ok, true);
  firstVulnerability(report).FixedVersion = "3.1";
  assert.equal(evaluateTrivyReport(report, fs).ok, false);
});

void test("secret dan misconfig dari kode aplikasi tetap memblokir", () => {
  const report = reportWith();
  report.Results.push({
    Target: "etc/nginx/nginx.conf",
    Class: "config",
    Type: "nginx",
    Misconfigurations: [
      {
        ID: "DS002",
        Severity: "HIGH",
        Title: "Contoh salah konfigurasi",
      },
    ],
    Secrets: [
      {
        RuleID: "generic-api-key",
        Severity: "HIGH",
        Title: "Contoh rahasia",
      },
    ],
  });
  const result = evaluateTrivyReport(report, options());
  assert.equal(result.ok, false);
  assert.equal(result.summary.blockers, 2);
  assert.deepEqual([...result.summary.remainingBlockers].map((item) => item.kind).sort(), [
    "misconfiguration",
    "secret",
  ]);
});

const VENDOR_ASSET_TARGET =
  "/opt/venv/lib/python3.13/site-packages/lightrag/api/webui/assets/index-B-_nFRI6.js";
const FAKER_COUNTRY_MATCH =
  "RE.RO.RS.RU.RW.SA.SB.SC.SD.SE." + "*".repeat(69) + "TL.TM.TN.TO.TR.TT.TV";

function reportWithVendorSecret(
  secret: Partial<Secret> = {},
  target = VENDOR_ASSET_TARGET,
): TestReport {
  const report = reportWith();
  report.Results.push({
    Target: target,
    Class: "secret",
    Secrets: [
      {
        RuleID: "sendgrid-api-token",
        Category: "SendGrid",
        Severity: "MEDIUM",
        Title: "SendGrid API token",
        StartLine: 865,
        EndLine: 865,
        Match: FAKER_COUNTRY_MATCH,
        Offset: 904005,
        ...secret,
      },
    ],
  });
  return report;
}

void test("false positive LightRAG Faker terverifikasi sebagai nonblokir", () => {
  const report = reportWithVendorSecret({});
  const result = evaluateTrivyReport(report, options());
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.summary.blockers, 0);
  assert.equal(result.summary.vendorFalsePositives.length, 1);
  assert.equal(firstVendorFalsePositive(result).id, "sendgrid-api-token");
  assert.equal(firstVendorFalsePositive(result).location, VENDOR_ASSET_TARGET);
  assert.equal(
    firstVendorFalsePositive(result).classification.candidateKind,
    "faker-country-code-sequence-masked",
  );
});

void test("token SendGrid format asli pada aset vendor LightRAG tetap memblokir", () => {
  const maskedTokenLine = 'const SENDGRID_API_KEY="' + "*".repeat(69) + '";';
  const unmaskedToken = `SG.${"A".repeat(22)}.${"B".repeat(43)}`;
  for (const match of [maskedTokenLine, unmaskedToken]) {
    const report = reportWithVendorSecret({ Match: match });
    const result = evaluateTrivyReport(report, options());
    assert.equal(result.ok, false, match);
    assert.equal(result.summary.vendorFalsePositives.length, 0);
    assert.equal(result.summary.blockers, 1);
    assert.match(firstBlocker(result).reason, /rahasia selalu memblokir/);
  }
});

void test("secret lain pada aset vendor LightRAG tetap memblokir", () => {
  const report = reportWithVendorSecret({ RuleID: "aws-access-key-id" });
  const result = evaluateTrivyReport(report, options());
  assert.equal(result.ok, false);
  assert.equal(result.summary.vendorFalsePositives.length, 0);
  assert.equal(result.summary.blockers, 1);
});

void test("secret pada file repo atau Dockerfile tetap memblokir", () => {
  for (const target of ["Dockerfile", "systems/platform/api/src/config/configuration.ts"]) {
    const report = reportWithVendorSecret({}, target);
    const result = evaluateTrivyReport(report, options());
    assert.equal(result.ok, false, target);
    assert.equal(result.summary.vendorFalsePositives.length, 0);
    assert.equal(result.summary.blockers, 1);
  }
});

void test("CLI mencatat jumlah false positive vendor terverifikasi", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "trivy-policy-vendor-"));
  try {
    const report = path.join(temp, "report.json");
    const baseReport = path.join(temp, "base-report.json");
    writeFileSync(report, JSON.stringify(reportWithVendorSecret({})));
    writeFileSync(baseReport, JSON.stringify(baseReportWith()));
    const passed = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.ts",
        "--image",
        IMAGE,
        "--image-id",
        IMAGE_ID,
        "--target",
        TARGET,
        "--platform",
        PLATFORM,
        "--base-image",
        BASE_REF,
        "--base-report",
        baseReport,
        "--report",
        report,
      ],
      { encoding: "utf8" },
    );
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /Temuan false-positive vendor terverifikasi \(nonblokir\)/);
    assert.match(passed.stdout, /"total":1/);
    assert.match(passed.stdout, /"sendgrid-api-token":1/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

void test("identitas image dan kelengkapan laporan diverifikasi", () => {
  const wrongId = reportWith();
  wrongId.Metadata.ImageID =
    "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
  assert.match(validateReportShape(wrongId, options()).join("; "), /ImageID tidak cocok/);

  const wrongName = reportWith({ ArtifactName: "image-lain:latest" });
  wrongName.Metadata.RepoTags = ["image-lain:latest"];
  assert.match(validateReportShape(wrongName, options()).join("; "), /ArtifactName tidak cocok/);

  assert.ok(validateReportShape({ SchemaVersion: 2 }, options()).length > 0);
  const truncated = reportWith();
  const truncatedVulns = resultAt(truncated, 0).Vulnerabilities;
  assert.ok(truncatedVulns);
  truncatedVulns[0] = { VulnerabilityID: "CVE-2026-0001" };
  assert.match(
    validateReportShape(truncated, options()).join("; "),
    /PkgName|InstalledVersion|Severity/,
  );
  assert.equal(evaluateTrivyReport(reportWith(), options({ expectedImageId: undefined })).ok, true);
});

void test("CLI gagal saat laporan hilang atau rusak dan lulus saat hanya ada temuan tanpa perbaikan", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "trivy-policy-test-"));
  try {
    const missing = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.ts",
        "--image",
        IMAGE,
        "--image-id",
        IMAGE_ID,
        "--target",
        TARGET,
        "--platform",
        PLATFORM,
        "--report",
        path.join(temp, "missing.json"),
      ],
      { encoding: "utf8" },
    );
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /tidak ditemukan/);

    const broken = path.join(temp, "broken.json");
    writeFileSync(broken, "{tidak valid");
    const invalid = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.ts",
        "--image",
        IMAGE,
        "--image-id",
        IMAGE_ID,
        "--target",
        TARGET,
        "--platform",
        PLATFORM,
        "--report",
        broken,
      ],
      { encoding: "utf8" },
    );
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /bukan JSON valid/);

    const report = path.join(temp, "report.json");
    const fixed = reportWith();
    firstVulnerability(fixed).FixedVersion = "1.2.4-1";
    writeFileSync(report, JSON.stringify(fixed));
    const baseReport = path.join(temp, "base-report.json");
    writeFileSync(baseReport, JSON.stringify(baseReportWith()));
    const summaryPath = path.join(temp, "summary.json");
    const passed = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.ts",
        "--image",
        IMAGE,
        "--image-id",
        IMAGE_ID,
        "--target",
        TARGET,
        "--platform",
        PLATFORM,
        "--base-image",
        BASE_REF,
        "--base-report",
        baseReport,
        "--report",
        report,
        "--summary",
        summaryPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /Bawaan image dasar/);
    assert.match(passed.stdout, /Temuan bawaan image dasar \(nonblokir\)/);
    const summary = z
      .object({
        summary: z.object({
          blockers: z.number(),
          baseInherited: z.array(z.unknown()),
        }),
      })
      .parse(JSON.parse(readFileSync(summaryPath, "utf8"))).summary;
    assert.equal(summary.blockers, 0);
    assert.equal(summary.baseInherited.length, 1);

    const mismatchReport = path.join(temp, "mismatch.json");
    writeFileSync(
      mismatchReport,
      JSON.stringify(
        baseReportWith({
          ArtifactName: "node:22.24.0-bookworm-slim@sha256:" + "f".repeat(64),
          Metadata: {
            ImageID: BASE_IMAGE_ID,
            RepoTags: ["node:22.24.0-bookworm-slim"],
            RepoDigests: [`node@sha256:${"f".repeat(64)}`],
          },
        }),
      ),
    );
    const mismatch = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.ts",
        "--image",
        IMAGE,
        "--image-id",
        IMAGE_ID,
        "--target",
        TARGET,
        "--platform",
        PLATFORM,
        "--base-image",
        BASE_REF,
        "--base-report",
        mismatchReport,
        "--report",
        report,
      ],
      { encoding: "utf8" },
    );
    assert.notEqual(mismatch.status, 0);
    assert.match(`${mismatch.stdout}\n${mismatch.stderr}`, /tidak cocok dengan base image/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
