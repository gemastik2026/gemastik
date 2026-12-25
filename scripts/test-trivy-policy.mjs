import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import { evaluateTrivyReport, validateReportShape } from "./ci/trivy-policy.mjs";

const IMAGE =
  "gemastik-ci-systems-platform-web-Dockerfile-production-linux-amd64:7f2690c1c87449a5a0941758e8c3dcfda09f4d5f";
const IMAGE_ID = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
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

function options(overrides = {}) {
  return {
    expectedImage: IMAGE,
    expectedImageId: IMAGE_ID,
    target: TARGET,
    platform: PLATFORM,
    ...overrides,
  };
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
    writeFileSync(report, JSON.stringify(reportWith()));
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
        "--report",
        report,
        "--summary",
        summaryPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /Belum ada perbaikan/);
    assert.equal(JSON.parse(readFileSync(summaryPath, "utf8")).summary.blockers, 0);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
