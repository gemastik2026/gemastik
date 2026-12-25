import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  evaluateTrivyReport,
  parseBaseImageReference,
  resolveBaseImageReference,
  validateBaseImageReference,
  validateReportShape,
} from "./ci/trivy-policy.mjs";
import { deriveBuildPlan } from "./ci/build-plan.mjs";

const IMAGE =
  "gemastik-ci-systems-platform-web-Dockerfile-production-linux-amd64:7f2690c1c87449a5a0941758e8c3dcfda09f4d5f";
const IMAGE_ID = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const BASE_REF =
  "node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e";
const BASE_IMAGE_ID = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const BASE_DIGEST = "sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e";
const TARGET = "systems/platform/web/Dockerfile#production";
const PLATFORM = "linux/amd64";

function reportWith(overrides = {}) {
  return {
    SchemaVersion: 2,
    ArtifactName: IMAGE,
    ArtifactType: "container_image",
    Metadata: {
      ImageID: IMAGE_ID,
      RepoTags: [IMAGE],
      OS: "debian",
      Architecture: "amd64",
    },
    Results: [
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
    ...overrides,
  };
}

function baseReportWith(overrides = {}) {
  return {
    SchemaVersion: 2,
    ArtifactName: BASE_REF,
    ArtifactType: "container_image",
    Metadata: {
      ImageID: BASE_IMAGE_ID,
      RepoTags: ["node:22.24.0-bookworm-slim"],
      RepoDigests: [`node@${BASE_DIGEST}`],
      OS: "debian",
      Architecture: "amd64",
    },
    Results: [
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
    ...overrides,
  };
}

function options(overrides = {}) {
  return {
    expectedImage: IMAGE,
    expectedImageId: IMAGE_ID,
    target: TARGET,
    platform: PLATFORM,
    ...overrides,
  };
}

function baseOptions(overrides = {}) {
  return options({ baseImage: BASE_REF, baseReport: baseReportWith(), ...overrides });
}

for (const status of ["affected", "will_not_fix", "fix_deferred"]) {
  test("kerentanan tanpa perbaikan dilaporkan untuk " + status, () => {
    const report = reportWith();
    const vuln = report.Results[0].Vulnerabilities[0];
    delete vuln.FixedVersion;
    vuln.Status = status;
    vuln.Severity = "CRITICAL";
    const result = evaluateTrivyReport(report, options());
    assert.equal(result.ok, true);
    assert.equal(result.summary.unfixed.length, 1);
    assert.equal(result.summary.unfixed[0].id, vuln.VulnerabilityID);
  });
}

test("perbaikan baru langsung memblokir tanpa mengubah kebijakan", () => {
  const report = reportWith();
  const vulns = report.Results[0].Vulnerabilities;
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
  assert.equal(result.summary.remainingBlockers[0].id, "CVE-2026-9999");
});

test("kerentanan bawaan image dasar nonblokir walau perbaikan tersedia", () => {
  const report = reportWith();
  report.Results[0].Vulnerabilities[0].FixedVersion = "1.2.4-1";
  const result = evaluateTrivyReport(report, baseOptions());
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.summary.totalFindings, 1);
  assert.equal(result.summary.baseInherited.length, 1);
  assert.equal(result.summary.baseInherited[0].id, "CVE-2026-0001");
  assert.equal(result.summary.blockers, 0);
});

test("perbaikan pada paket yang ditambahkan aplikasi tetap memblokir", () => {
  const report = reportWith();
  report.Results[0].Vulnerabilities[0].FixedVersion = "1.2.4-1";
  report.Results[0].Vulnerabilities.push({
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
  assert.equal(result.summary.remainingBlockers[0].id, "CVE-2026-APP1");
  assert.match(result.summary.remainingBlockers[0].reason, /perbaikan tersedia/);
});

test("rahasia dan salah konfigurasi bawaan image dasar dicatat nonblokir", () => {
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
  const report = reportWith();
  report.Results[0].Vulnerabilities[0].FixedVersion = "1.2.4-1";
  report.Results.push({
    Target: "opt/vendor/chart/values.yaml",
    Class: "config",
    Type: "helm",
    Misconfigurations: structuredClone(base.Results[1].Misconfigurations),
    Secrets: structuredClone(base.Results[1].Secrets),
  });
  const inherited = evaluateTrivyReport(report, baseOptions({ baseReport: base }));
  assert.equal(inherited.ok, true, inherited.errors.join("; "));
  assert.equal(inherited.summary.baseInherited.length, 3);

  report.Results[1].Secrets.push({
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
  assert.match(blocked.summary.remainingBlockers[0].reason, /rahasia selalu memblokir/);
});

test("referensi base image wajib tag versi spesifik dan digest sha256", () => {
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

test("resolusi base image mengikuti tahap target dan rantai alias Dockerfile", () => {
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

test("semua target build memakai base image tag versi spesifik dan digest", () => {
  const plan = deriveBuildPlan({ root: process.cwd() });
  assert.equal(plan.ok, true, plan.failures.join("; "));
  for (const target of plan.targets) {
    const source = readFileSync(target.dockerfile, "utf8");
    const reference = resolveBaseImageReference(source, target.target || "");
    assert.deepEqual(validateBaseImageReference(reference), [], target.id);
  }
  const lock = JSON.parse(readFileSync("systems/ai-plane/models.lock.json", "utf8"));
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

test("sistem operasi kedaluwarsa dan status tidak jelas memblokir", () => {
  const report = reportWith();
  for (const status of ["fixed", "unknown", ""]) {
    report.Results[0].Vulnerabilities[0].Status = status;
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

test("pemindaian filesystem mengikuti kebijakan kerentanan yang sama", () => {
  const report = reportWith({ ArtifactType: "repository", ArtifactName: "." });
  const fs = { target: "filesystem", scope: "fs" };
  assert.equal(evaluateTrivyReport(report, fs).ok, true);
  report.Results[0].Vulnerabilities[0].FixedVersion = "3.1";
  assert.equal(evaluateTrivyReport(report, fs).ok, false);
});

test("secret dan misconfig dari kode aplikasi tetap memblokir", () => {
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
  assert.deepEqual(result.summary.remainingBlockers.map((item) => item.kind).sort(), [
    "misconfiguration",
    "secret",
  ]);
});

const VENDOR_ASSET_TARGET =
  "/opt/venv/lib/python3.13/site-packages/lightrag/api/webui/assets/index-B-_nFRI6.js";
const FAKER_COUNTRY_MATCH =
  "RE.RO.RS.RU.RW.SA.SB.SC.SD.SE." + "*".repeat(69) + "TL.TM.TN.TO.TR.TT.TV";

function reportWithVendorSecret(secret, target = VENDOR_ASSET_TARGET) {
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

test("false positive LightRAG Faker terverifikasi sebagai nonblokir", () => {
  const report = reportWithVendorSecret({});
  const result = evaluateTrivyReport(report, options());
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.summary.blockers, 0);
  assert.equal(result.summary.vendorFalsePositives.length, 1);
  assert.equal(result.summary.vendorFalsePositives[0].id, "sendgrid-api-token");
  assert.equal(result.summary.vendorFalsePositives[0].location, VENDOR_ASSET_TARGET);
  assert.equal(
    result.summary.vendorFalsePositives[0].classification.candidateKind,
    "faker-country-code-sequence-masked",
  );
});

test("token SendGrid format asli pada aset vendor LightRAG tetap memblokir", () => {
  const maskedTokenLine = 'const SENDGRID_API_KEY="' + "*".repeat(69) + '";';
  const unmaskedToken = `SG.${"A".repeat(22)}.${"B".repeat(43)}`;
  for (const match of [maskedTokenLine, unmaskedToken]) {
    const report = reportWithVendorSecret({ Match: match });
    const result = evaluateTrivyReport(report, options());
    assert.equal(result.ok, false, match);
    assert.equal(result.summary.vendorFalsePositives.length, 0);
    assert.equal(result.summary.blockers, 1);
    assert.match(result.summary.remainingBlockers[0].reason, /rahasia selalu memblokir/);
  }
});

test("secret lain pada aset vendor LightRAG tetap memblokir", () => {
  const report = reportWithVendorSecret({ RuleID: "aws-access-key-id" });
  const result = evaluateTrivyReport(report, options());
  assert.equal(result.ok, false);
  assert.equal(result.summary.vendorFalsePositives.length, 0);
  assert.equal(result.summary.blockers, 1);
});

test("secret pada file repo atau Dockerfile tetap memblokir", () => {
  for (const target of ["Dockerfile", "systems/platform/api/src/config/configuration.ts"]) {
    const report = reportWithVendorSecret({}, target);
    const result = evaluateTrivyReport(report, options());
    assert.equal(result.ok, false, target);
    assert.equal(result.summary.vendorFalsePositives.length, 0);
    assert.equal(result.summary.blockers, 1);
  }
});

test("CLI mencatat jumlah false positive vendor terverifikasi", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "trivy-policy-vendor-"));
  try {
    const report = path.join(temp, "report.json");
    const baseReport = path.join(temp, "base-report.json");
    writeFileSync(report, JSON.stringify(reportWithVendorSecret({})));
    writeFileSync(baseReport, JSON.stringify(baseReportWith()));
    const passed = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.mjs",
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

test("identitas image dan kelengkapan laporan diverifikasi", () => {
  const wrongId = reportWith();
  wrongId.Metadata.ImageID =
    "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
  assert.match(validateReportShape(wrongId, options()).join("; "), /ImageID tidak cocok/);

  const wrongName = reportWith({ ArtifactName: "image-lain:latest" });
  wrongName.Metadata.RepoTags = ["image-lain:latest"];
  assert.match(validateReportShape(wrongName, options()).join("; "), /ArtifactName tidak cocok/);

  assert.ok(validateReportShape({ SchemaVersion: 2 }, options()).length > 0);
  const truncated = reportWith();
  truncated.Results[0].Vulnerabilities[0] = { VulnerabilityID: "CVE-2026-0001" };
  assert.match(
    validateReportShape(truncated, options()).join("; "),
    /PkgName|InstalledVersion|Severity/,
  );
  assert.equal(evaluateTrivyReport(reportWith(), options({ expectedImageId: undefined })).ok, true);
});

test("CLI gagal saat laporan hilang atau rusak dan lulus saat hanya ada temuan tanpa perbaikan", () => {
  const temp = mkdtempSync(path.join(tmpdir(), "trivy-policy-test-"));
  try {
    const missing = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.mjs",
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
        "scripts/ci/trivy-policy.mjs",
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
    fixed.Results[0].Vulnerabilities[0].FixedVersion = "1.2.4-1";
    writeFileSync(report, JSON.stringify(fixed));
    const baseReport = path.join(temp, "base-report.json");
    writeFileSync(baseReport, JSON.stringify(baseReportWith()));
    const summaryPath = path.join(temp, "summary.json");
    const passed = spawnSync(
      process.execPath,
      [
        "scripts/ci/trivy-policy.mjs",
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
    const summary = JSON.parse(readFileSync(summaryPath, "utf8")).summary;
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
        "scripts/ci/trivy-policy.mjs",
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
