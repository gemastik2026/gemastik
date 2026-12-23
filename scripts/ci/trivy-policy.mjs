import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const TRIVY_IMAGE = process.env.TRIVY_IMAGE ?? "aquasec/trivy:0.77.0";
export const EXCEPTIONS_PATH = ".github/ci/trivy-exceptions.json";
const SEVERITIES = new Set(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const REQUIRED_EXCEPTION_FIELDS = [
  "advisoryId",
  "packageName",
  "installedVersion",
  "location",
  "target",
  "platform",
  "severity",
  "expiresAt",
  "owner",
  "approvedBy",
  "approvalRef",
  "noFixEvidence",
  "runtimeExposure",
  "mitigation",
  "residualRisk",
];
const EXCEPTION_FIELDS = new Set(REQUIRED_EXCEPTION_FIELDS);
const ADVISORY_PATTERN =
  /^(?:CVE-\d{4}-\d{4,}|GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}|(?:DLA|DSA|ELA|RLSA|ALAS|ALAS2|RHSA|USN|BIT)-[A-Za-z0-9-]+)$/;
const UTC_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export class TrivyPolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = "TrivyPolicyError";
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function validateExceptionsDocument(document) {
  const errors = [];
  if (!isRecord(document)) return ["Dokumen pengecualian Trivy harus berupa object"];
  if (document.schemaVersion !== 1) errors.push("schemaVersion pengecualian Trivy harus 1");
  const allowedTopLevel = new Set(["schemaVersion", "exceptions"]);
  for (const key of Object.keys(document)) {
    if (!allowedTopLevel.has(key)) errors.push(`Field tingkat atas tidak dikenal: ${key}`);
  }
  if (!Array.isArray(document.exceptions)) {
    errors.push("exceptions harus berupa array");
    return errors;
  }
  const seenKeys = new Set();
  for (const [index, entry] of document.exceptions.entries()) {
    const prefix = `exceptions[${index}]`;
    if (!isRecord(entry)) {
      errors.push(`${prefix} harus berupa object`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!EXCEPTION_FIELDS.has(key)) errors.push(`${prefix} field tidak dikenal: ${key}`);
    }
    for (const field of REQUIRED_EXCEPTION_FIELDS) {
      if (!normalizedString(entry[field])) errors.push(`${prefix}.${field} wajib diisi`);
    }
    for (const field of REQUIRED_EXCEPTION_FIELDS) {
      const value = normalizedString(entry[field]);
      if (!value) continue;
      if (value.includes("*") || value.includes("?")) {
        errors.push(`${prefix}.${field} tidak boleh memakai wildcard`);
      }
      if (value.length > 500) errors.push(`${prefix}.${field} terlalu panjang`);
    }
    const advisoryId = normalizedString(entry.advisoryId);
    if (advisoryId && !ADVISORY_PATTERN.test(advisoryId)) {
      errors.push(`${prefix}.advisoryId bukan ID advisory yang didukung`);
    }
    const severity = normalizedString(entry.severity).toUpperCase();
    if (severity && !SEVERITIES.has(severity)) {
      errors.push(`${prefix}.severity harus salah satu dari ${[...SEVERITIES].join(", ")}`);
    }
    if (normalizedString(entry.severity) !== severity) {
      errors.push(`${prefix}.severity harus huruf besar`);
    }
    const expiresAt = normalizedString(entry.expiresAt);
    if (expiresAt && !UTC_DATE_PATTERN.test(expiresAt)) {
      errors.push(`${prefix}.expiresAt harus berformat UTC YYYY-MM-DDTHH:mm:ssZ`);
    } else if (expiresAt && Number.isNaN(Date.parse(expiresAt))) {
      errors.push(`${prefix}.expiresAt bukan tanggal yang valid`);
    }
    const key = [
      advisoryId,
      normalizedString(entry.packageName),
      normalizedString(entry.installedVersion),
      normalizedString(entry.location),
      normalizedString(entry.target),
      normalizedString(entry.platform),
      severity,
    ].join("|");
    if (seenKeys.has(key)) errors.push(`${prefix} duplikat untuk ${key}`);
    seenKeys.add(key);
  }
  return errors;
}

export function loadExceptions(filePath) {
  if (!existsSync(filePath)) {
    throw new TrivyPolicyError(`Berkas pengecualian Trivy tidak ditemukan: ${filePath}`);
  }
  let document;
  try {
    document = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new TrivyPolicyError(
      `Berkas pengecualian Trivy bukan JSON valid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const errors = validateExceptionsDocument(document);
  if (errors.length > 0) {
    throw new TrivyPolicyError(`Pengecualian Trivy tidak valid: ${errors.join("; ")}`);
  }
  return document.exceptions.map((entry) => ({
    ...Object.fromEntries(
      REQUIRED_EXCEPTION_FIELDS.filter((field) => field !== "severity").map((field) => [
        field,
        normalizedString(entry[field]),
      ]),
    ),
    severity: normalizedString(entry.severity).toUpperCase(),
  }));
}

function resultLocation(result, entry) {
  const target = normalizedString(result?.Target);
  const packagePath = normalizedString(entry?.PkgPath);
  if (packagePath && packagePath !== target) return `${target}:${packagePath}`;
  if (result?.Class === "os-pkgs") {
    const osTarget = /^.*\s+\(([^()]+)\)$/.exec(target);
    if (osTarget) return osTarget[1];
  }
  return target;
}

function compareException(finding, exception) {
  return (
    exception.advisoryId === finding.advisoryId &&
    exception.packageName === finding.packageName &&
    exception.installedVersion === finding.installedVersion &&
    exception.location === finding.location &&
    exception.target === finding.target &&
    exception.platform === finding.platform &&
    exception.severity === finding.severity
  );
}

export function validateReportShape(report, options = {}) {
  const errors = [];
  if (!isRecord(report)) return ["Laporan Trivy harus berupa object"];
  if (!Number.isInteger(report.SchemaVersion) || report.SchemaVersion < 2) {
    errors.push("SchemaVersion laporan Trivy tidak valid");
  }
  const artifactName = normalizedString(report.ArtifactName);
  if (!artifactName) errors.push("ArtifactName laporan Trivy kosong");
  if (report.ArtifactType !== "container_image") {
    errors.push(`ArtifactType harus container_image, ditemukan ${report.ArtifactType ?? "kosong"}`);
  }
  if (!isRecord(report.Metadata)) {
    errors.push("Metadata laporan Trivy tidak valid");
  } else {
    if (!normalizedString(report.Metadata.ImageID)) {
      errors.push("Metadata.ImageID laporan Trivy kosong");
    }
    if (
      report.Metadata.RepoTags !== undefined &&
      report.Metadata.RepoTags !== null &&
      !Array.isArray(report.Metadata.RepoTags)
    ) {
      errors.push("Metadata.RepoTags laporan Trivy tidak valid");
    }
  }
  if (!Array.isArray(report.Results)) {
    errors.push("Results laporan Trivy harus berupa array");
    return errors;
  }
  for (const [index, result] of report.Results.entries()) {
    if (!isRecord(result)) {
      errors.push(`Results[${index}] harus berupa object`);
      continue;
    }
    if (!normalizedString(result.Target)) errors.push(`Results[${index}].Target kosong`);
    for (const field of ["Vulnerabilities", "Secrets", "Misconfigurations"]) {
      if (result[field] !== undefined && result[field] !== null && !Array.isArray(result[field])) {
        errors.push(`Results[${index}].${field} harus berupa array`);
      }
    }
    for (const [vulnIndex, vuln] of (result.Vulnerabilities ?? []).entries()) {
      if (!isRecord(vuln)) {
        errors.push(`Results[${index}].Vulnerabilities[${vulnIndex}] tidak valid`);
        continue;
      }
      for (const field of ["VulnerabilityID", "PkgName", "InstalledVersion", "Severity"]) {
        if (!normalizedString(vuln[field])) {
          errors.push(`Results[${index}].Vulnerabilities[${vulnIndex}].${field} kosong`);
        }
      }
      if (
        normalizedString(vuln.Severity) &&
        !SEVERITIES.has(normalizedString(vuln.Severity).toUpperCase())
      ) {
        errors.push(`Results[${index}].Vulnerabilities[${vulnIndex}].Severity tidak dikenal`);
      }
    }
  }
  if (options.expectedImageId) {
    if (normalizedString(report.Metadata?.ImageID) !== options.expectedImageId) {
      errors.push("Metadata.ImageID tidak cocok dengan image yang dibangun");
    }
  }
  if (options.expectedImage) {
    const tags = Array.isArray(report.Metadata?.RepoTags) ? report.Metadata.RepoTags : [];
    if (artifactName !== options.expectedImage && !tags.includes(options.expectedImage)) {
      errors.push(
        `ArtifactName tidak cocok dengan image yang diharapkan: ${options.expectedImage}`,
      );
    }
  }
  return errors;
}

export function evaluateTrivyReport(report, options = {}) {
  const exceptions = options.exceptions ?? [];
  const target = normalizedString(options.target);
  const platform = normalizedString(options.platform) || "linux/amd64";
  const scope = options.scope ?? "image";
  const now = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  const errors = [];
  const summary = {
    image: normalizedString(report?.ArtifactName) || options.expectedImage || "unknown",
    imageId: normalizedString(report?.Metadata?.ImageID),
    target,
    platform,
    scope,
    totalFindings: 0,
    validExceptions: 0,
    blockers: 0,
    remainingBlockers: [],
    usedExceptions: [],
    expiredExceptions: [],
  };
  if (!target) errors.push("Target image wajib diisi");
  if (!platform) errors.push("Platform image wajib diisi");
  if (scope !== "image" && exceptions.length > 0) {
    errors.push("Pengecualian Trivy hanya boleh dipakai untuk pemindaian image produksi");
  }
  const shapeErrors = validateReportShape(report, options);
  errors.push(...shapeErrors);
  if (errors.length > 0) {
    return { ok: false, errors, summary };
  }
  const exceptionList = scope === "image" ? exceptions : [];
  const blockerList = [];
  for (const result of report.Results) {
    for (const vuln of result.Vulnerabilities ?? []) {
      summary.totalFindings += 1;
      const finding = {
        kind: "vulnerability",
        advisoryId: normalizedString(vuln.VulnerabilityID),
        packageName: normalizedString(vuln.PkgName),
        installedVersion: normalizedString(vuln.InstalledVersion),
        location: resultLocation(result, vuln),
        target,
        platform,
        severity: normalizedString(vuln.Severity).toUpperCase(),
        fixedVersion: normalizedString(vuln.FixedVersion),
        title: normalizedString(vuln.Title).slice(0, 200),
      };
      if (finding.fixedVersion) {
        summary.blockers += 1;
        blockerList.push({
          kind: finding.kind,
          id: finding.advisoryId,
          packageName: finding.packageName,
          installedVersion: finding.installedVersion,
          location: finding.location,
          severity: finding.severity,
          reason: `perbaikan tersedia: ${finding.fixedVersion}`,
        });
        continue;
      }
      const matching = exceptionList.filter((exception) => compareException(finding, exception));
      const valid = matching.filter((exception) => Date.parse(exception.expiresAt) > now.getTime());
      const expired = matching.filter(
        (exception) => Date.parse(exception.expiresAt) <= now.getTime(),
      );
      for (const exception of expired) {
        summary.expiredExceptions.push(exception.advisoryId);
      }
      if (valid.length > 0) {
        summary.validExceptions += 1;
        summary.usedExceptions.push({
          advisoryId: finding.advisoryId,
          packageName: finding.packageName,
          installedVersion: finding.installedVersion,
          location: finding.location,
          expiresAt: valid[0].expiresAt,
        });
      } else {
        summary.blockers += 1;
        const reason =
          expired.length > 0 ? "pengecualian kedaluwarsa" : "tidak ada pengecualian yang cocok";
        blockerList.push({
          kind: finding.kind,
          id: finding.advisoryId,
          packageName: finding.packageName,
          installedVersion: finding.installedVersion,
          location: finding.location,
          severity: finding.severity,
          reason,
        });
      }
    }
    for (const secret of result.Secrets ?? []) {
      summary.totalFindings += 1;
      summary.blockers += 1;
      blockerList.push({
        kind: "secret",
        id: normalizedString(secret.RuleID) || "secret",
        location: resultLocation(result, secret),
        severity: normalizedString(secret.Severity).toUpperCase() || "UNKNOWN",
        reason: "rahasia selalu memblokir",
      });
    }
    for (const misconfig of result.Misconfigurations ?? []) {
      summary.totalFindings += 1;
      summary.blockers += 1;
      blockerList.push({
        kind: "misconfiguration",
        id: normalizedString(misconfig.ID) || normalizedString(misconfig.AVDID) || "misconfig",
        location: resultLocation(result, misconfig),
        severity: normalizedString(misconfig.Severity).toUpperCase() || "UNKNOWN",
        reason: "salah konfigurasi selalu memblokir",
      });
    }
  }
  summary.remainingBlockers = blockerList.slice(0, 100);
  if (summary.blockers > 0) {
    errors.push(`${summary.blockers} temuan Trivy memblokir untuk ${summary.image}`);
  }
  return { ok: errors.length === 0 && summary.blockers === 0, errors, summary };
}

export function runTrivyScan(options) {
  const reportDir = mkdtempSync(path.join(tmpdir(), "trivy-policy-"));
  const reportPath = path.join(reportDir, "report.json");
  const containerReport = "/work/report.json";
  const args = [
    "run",
    "--rm",
    "-v",
    "/var/run/docker.sock:/var/run/docker.sock",
    "-v",
    `${reportDir}:/work`,
    TRIVY_IMAGE,
    "image",
    "--format",
    "json",
    "--output",
    containerReport,
    "--exit-code",
    "0",
    "--scanners",
    "vuln,secret,misconfig",
    "--ignore-unfixed=false",
    "--severity",
    "UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL",
    "--image-src",
    "docker",
    "--timeout",
    "20m",
    options.image,
  ];
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    rmSync(reportDir, { recursive: true, force: true });
    const detail = result.error
      ? result.error.message
      : `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim().slice(-1000);
    throw new TrivyPolicyError(
      `Pemindaian Trivy gagal dijalankan: ${detail || `kode ${String(result.status)}`}`,
    );
  }
  if (!existsSync(reportPath)) {
    rmSync(reportDir, { recursive: true, force: true });
    throw new TrivyPolicyError("Laporan JSON Trivy tidak dihasilkan");
  }
  return { reportPath, cleanup: () => rmSync(reportDir, { recursive: true, force: true }) };
}

export function parseArgs(argv) {
  const options = { scope: "image" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--image") options.image = argv[++index];
    else if (arg === "--image-id") options.expectedImageId = argv[++index];
    else if (arg === "--target") options.target = argv[++index];
    else if (arg === "--platform") options.platform = argv[++index];
    else if (arg === "--report") options.report = argv[++index];
    else if (arg === "--exceptions") options.exceptions = argv[++index];
    else if (arg === "--scope") options.scope = argv[++index];
    else if (arg === "--summary") options.summary = argv[++index];
    else if (arg === "--now") options.now = argv[++index];
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new TrivyPolicyError(`Argumen tidak dikenal: ${arg}`);
  }
  return options;
}

function usage() {
  return [
    "Pemakaian: node scripts/ci/trivy-policy.mjs --image <tag> --image-id <sha256:...> --target <dockerfile#target> --platform <platform> [--exceptions .github/ci/trivy-exceptions.json] [--report <file.json>] [--summary <file.json>]",
    "Tanpa --report, skrip menjalankan aquasec/trivy:0.77.0 image dan mengevaluasi laporan JSON lengkap.",
  ].join("\n");
}

function writeSummary(summary, result, targetPath) {
  const lines = [
    "## Kebijakan Trivy image",
    "",
    "| Image | Target | Platform | Total | Pengecualian sah | Pemblokir |",
    "| --- | --- | --- | ---: | ---: | ---: |",
    `| \`${summary.image}\` | \`${summary.target}\` | \`${summary.platform}\` | ${String(summary.totalFindings)} | ${String(summary.validExceptions)} | ${String(summary.blockers)} |`,
    "",
    `Status: **${result.ok ? "lulus" : "gagal"}**`,
  ];
  for (const blocker of summary.remainingBlockers.slice(0, 20)) {
    lines.push(
      `- ${blocker.kind} \`${blocker.id ?? "-"}\` ${blocker.packageName ? `paket \`${blocker.packageName}@${blocker.installedVersion}\`` : ""} di \`${blocker.location ?? "-"}\` (${blocker.severity}): ${blocker.reason}`,
    );
  }
  if (result.errors.length > 0) {
    lines.push("", "Galat kebijakan:");
    for (const error of result.errors) lines.push(`- ${error}`);
  }
  const text = lines.join("\n") + "\n";
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (targetPath)
    writeFileSync(targetPath, JSON.stringify({ summary, errors: result.errors }, null, 2) + "\n");
  process.stdout.write(text);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  if (!options.image) throw new TrivyPolicyError("--image wajib diisi");
  if (!options.target) throw new TrivyPolicyError("--target wajib diisi");
  if (!options.platform) throw new TrivyPolicyError("--platform wajib diisi");
  if (!options.expectedImageId) throw new TrivyPolicyError("--image-id wajib diisi");
  const exceptions = loadExceptions(options.exceptions ?? EXCEPTIONS_PATH);
  let reportPath = options.report;
  let cleanup = () => undefined;
  try {
    if (!reportPath) {
      const scan = runTrivyScan({ image: options.image });
      reportPath = scan.reportPath;
      cleanup = scan.cleanup;
    }
    if (!existsSync(reportPath))
      throw new TrivyPolicyError(`Laporan Trivy tidak ditemukan: ${reportPath}`);
    let report;
    try {
      report = JSON.parse(readFileSync(reportPath, "utf8"));
    } catch (error) {
      throw new TrivyPolicyError(
        `Laporan Trivy bukan JSON valid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const result = evaluateTrivyReport(report, {
      exceptions,
      expectedImage: options.image,
      expectedImageId: options.expectedImageId,
      target: options.target,
      platform: options.platform,
      scope: options.scope,
      now: options.now,
    });
    writeSummary(result.summary, result, options.summary);
    if (!result.ok) process.exitCode = 1;
  } finally {
    cleanup();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[trivy-policy] ${message}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## Kebijakan Trivy image\n\nGagal: ${message}\n`,
      );
    }
    process.exitCode = 1;
  }
}
