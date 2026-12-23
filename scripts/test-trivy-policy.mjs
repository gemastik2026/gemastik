import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {
  evaluateTrivyReport,
  validateExceptionsDocument,
  validateReportShape,
} from "./ci/trivy-policy.mjs";

const IMAGE =
  "gemastik-ci-systems-platform-web-Dockerfile-production-linux-amd64:7f2690c1c87449a5a0941758e8c3dcfda09f4d5f";
const IMAGE_ID = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TARGET = "systems/platform/web/Dockerfile#production";
const PLATFORM = "linux/amd64";
const NOW = new Date("2026-12-23T00:00:00Z");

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
            Severity: "HIGH",
            Title: "Contoh kerentanan tanpa perbaikan",
          },
        ],
      },
    ],
    ...overrides,
  };
}

function exceptionWith(overrides = {}) {
  return {
    advisoryId: "CVE-2026-0001",
    packageName: "contoh-paket",
    installedVersion: "1.2.3-1",
    location: "debian 12.8",
    target: TARGET,
    platform: PLATFORM,
    severity: "HIGH",
    expiresAt: "2027-03-31T00:00:00Z",
    owner: "pemilik-layanan",
    approvedBy: "peninjau-keamanan",
    approvalRef: "https://example.invalid/approval/1",
    noFixEvidence: "Pemasok belum menyediakan versi perbaikan untuk 1.2.3-1",
    runtimeExposure: "Hanya dipakai saat build dan tidak menerima input jaringan",
    mitigation: "Kompensasi diterapkan dan diuji",
    residualRisk: "Risiko rendah setelah mitigasi",
    ...overrides,
  };
}

function options(overrides = {}) {
  return {
    exceptions: [exceptionWith()],
    expectedImage: IMAGE,
    expectedImageId: IMAGE_ID,
    target: TARGET,
    platform: PLATFORM,
    now: NOW,
    ...overrides,
  };
}

test("laporan valid dengan pengecualian yang cocok menghasilkan nol pemblokir", () => {
  const result = evaluateTrivyReport(reportWith(), options());
  assert.equal(result.ok, true);
  assert.equal(result.summary.totalFindings, 1);
  assert.equal(result.summary.validExceptions, 1);
  assert.equal(result.summary.blockers, 0);
  assert.equal(result.summary.usedExceptions.length, 1);
});

test("pengecualian ditolak jika versi, lokasi, target, platform, atau severity berubah", () => {
  for (const change of [
    { PkgName: "contoh-paket-lain" },
    { InstalledVersion: "1.2.4-1" },
    { Severity: "CRITICAL" },
  ]) {
    const report = reportWith();
    Object.assign(report.Results[0].Vulnerabilities[0], change);
    assert.equal(evaluateTrivyReport(report, options()).ok, false);
  }
  assert.equal(
    evaluateTrivyReport(reportWith(), options({ target: "systems/ppid/web/Dockerfile#production" }))
      .ok,
    false,
  );
  assert.equal(evaluateTrivyReport(reportWith(), options({ platform: "linux/arm64" })).ok, false);
  const report = reportWith();
  report.Results[0].Target = "usr/local/lib/python3.13/site-packages";
  assert.equal(evaluateTrivyReport(report, options()).ok, false);
});

test("lokasi paket OS tidak bergantung pada tag image", () => {
  for (const prefix of ["image-lama:abc", "gemastik-ci-heavy-systems-mineru:def456"]) {
    const report = reportWith();
    report.Results[0].Target = `${prefix} (debian 12.8)`;
    const result = evaluateTrivyReport(report, options());
    assert.equal(result.ok, true);
    assert.equal(result.summary.validExceptions, 1);
  }
  const changedOs = reportWith();
  changedOs.Results[0].Target = "image-lama:abc (debian 13)";
  assert.equal(evaluateTrivyReport(changedOs, options()).ok, false);
});

test("pengecualian kedaluwarsa dan perbaikan yang tersedia tetap memblokir", () => {
  const expired = evaluateTrivyReport(
    reportWith(),
    options({ now: new Date("2027-04-01T00:00:00Z") }),
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.summary.blockers, 1);
  assert.match(expired.summary.remainingBlockers[0].reason, /kedaluwarsa/);

  const fixed = reportWith();
  fixed.Results[0].Vulnerabilities[0].FixedVersion = "1.2.4-1";
  const result = evaluateTrivyReport(fixed, options());
  assert.equal(result.ok, false);
  assert.match(result.summary.remainingBlockers[0].reason, /perbaikan tersedia/);
});

test("temuan baru di luar cakupan memblokir walau ada satu temuan sah", () => {
  const report = reportWith();
  report.Results[0].Vulnerabilities.push({
    VulnerabilityID: "CVE-2026-9999",
    PkgName: "paket-baru",
    InstalledVersion: "9.9.9",
    FixedVersion: "",
    Severity: "MEDIUM",
    Title: "Temuan baru",
  });
  const result = evaluateTrivyReport(report, options());
  assert.equal(result.ok, false);
  assert.equal(result.summary.totalFindings, 2);
  assert.equal(result.summary.validExceptions, 1);
  assert.equal(result.summary.blockers, 1);
  assert.equal(result.summary.remainingBlockers[0].id, "CVE-2026-9999");
});

test("rahasia dan salah konfigurasi selalu memblokir", () => {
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

test("pengecualian hanya berlaku untuk pemindaian image produksi", () => {
  const result = evaluateTrivyReport(reportWith(), options({ scope: "fs" }));
  assert.equal(result.ok, false);
  assert.equal(result.summary.validExceptions, 0);
  assert.match(result.errors.join("; "), /hanya boleh dipakai/);
});

test("validasi daftar pengecualian menolak wildcard, severity saja, CVE saja, dan metadata tidak lengkap", () => {
  assert.deepEqual(
    validateExceptionsDocument({ schemaVersion: 1, exceptions: [exceptionWith()] }),
    [],
  );
  assert.ok(
    validateExceptionsDocument({
      schemaVersion: 1,
      exceptions: [exceptionWith({ packageName: "contoh-*" })],
    }).some((error) => error.includes("wildcard")),
  );
  assert.ok(
    validateExceptionsDocument({
      schemaVersion: 1,
      exceptions: [exceptionWith({ severity: "ALL" })],
    }).some((error) => error.includes("severity")),
  );
  const cveOnly = exceptionWith();
  for (const field of ["packageName", "installedVersion", "location", "target", "platform"]) {
    cveOnly[field] = "";
  }
  assert.ok(
    validateExceptionsDocument({ schemaVersion: 1, exceptions: [cveOnly] }).some((error) =>
      error.includes("wajib diisi"),
    ),
  );
  assert.ok(
    validateExceptionsDocument({
      schemaVersion: 1,
      exceptions: [exceptionWith({ expiresAt: "2027-03-31" })],
    }).some((error) => error.includes("UTC")),
  );
  assert.ok(
    validateExceptionsDocument({
      schemaVersion: 1,
      exceptions: [exceptionWith(), exceptionWith()],
    }).some((error) => error.includes("duplikat")),
  );
  assert.ok(
    validateExceptionsDocument({
      schemaVersion: 1,
      exceptions: [exceptionWith({ extra: "x" })],
    }).some((error) => error.includes("tidak dikenal")),
  );
  assert.ok(
    validateExceptionsDocument({
      schemaVersion: 1,
      exceptions: [exceptionWith({ approvalRef: "" })],
    }).some((error) => error.includes("approvalRef")),
  );
});

test("CLI gagal saat laporan hilang, rusak, atau pengecualian tidak valid", () => {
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

    const invalidExceptions = path.join(temp, "exceptions.json");
    writeFileSync(
      invalidExceptions,
      JSON.stringify({ schemaVersion: 1, exceptions: [exceptionWith({ packageName: "paket-*" })] }),
    );
    const report = path.join(temp, "report.json");
    writeFileSync(report, JSON.stringify(reportWith()));
    const invalidPolicy = spawnSync(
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
        report,
        "--exceptions",
        invalidExceptions,
      ],
      { encoding: "utf8" },
    );
    assert.notEqual(invalidPolicy.status, 0);
    assert.match(invalidPolicy.stderr, /wildcard/);

    const summaryPath = path.join(temp, "summary.json");
    const validExceptions = path.join(temp, "valid-exceptions.json");
    writeFileSync(
      validExceptions,
      JSON.stringify({ schemaVersion: 1, exceptions: [exceptionWith()] }),
    );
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
        "--report",
        report,
        "--exceptions",
        validExceptions,
        "--now",
        "2026-12-23T00:00:00Z",
        "--summary",
        summaryPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /Pengecualian sah/);
    assert.equal(JSON.parse(readFileSync(summaryPath, "utf8")).summary.blockers, 0);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("exceptions kosong di repo tetap berupa dokumen valid", async () => {
  const { loadExceptions } = await import("./ci/trivy-policy.mjs");
  assert.deepEqual(loadExceptions(".github/ci/trivy-exceptions.json"), []);
});
