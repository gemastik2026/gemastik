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
const SEVERITIES = new Set(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]);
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

export function validateReportShape(report, options = {}) {
  const errors = [];
  if (!isRecord(report)) return ["Laporan Trivy harus berupa object"];
  if (!Number.isInteger(report.SchemaVersion) || report.SchemaVersion < 2) {
    errors.push("SchemaVersion laporan Trivy tidak valid");
  }
  const artifactName = normalizedString(report.ArtifactName);
  if (!artifactName) errors.push("ArtifactName laporan Trivy kosong");
  if (options.scope === "fs") {
    if (report.ArtifactType !== "repository") errors.push("Laporan filesystem wajib tersedia");
  } else if (report.ArtifactType !== "container_image") {
    errors.push(`ArtifactType harus container_image, ditemukan ${report.ArtifactType ?? "kosong"}`);
  } else if (!isRecord(report.Metadata)) {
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
  if (!Array.isArray(report.Results) || report.Results.length === 0) {
    errors.push("Results laporan Trivy harus berupa array berisi hasil");
    return errors;
  }
  for (const [index, result] of report.Results.entries()) {
    if (!isRecord(result)) {
      errors.push(`Results[${index}] harus berupa object`);
      continue;
    }
    if (!normalizedString(result.Target)) errors.push(`Results[${index}].Target kosong`);
    for (const field of ["Vulnerabilities", "Secrets", "Misconfigurations"]) {
      if (result[field] !== undefined && !Array.isArray(result[field])) {
        errors.push(`Results[${index}].${field} harus berupa array`);
      }
    }
    if (!Array.isArray(result.Vulnerabilities)) continue;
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
      if (vuln.FixedVersion !== undefined && typeof vuln.FixedVersion !== "string") {
        errors.push("FixedVersion laporan Trivy tidak valid");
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
  const target = normalizedString(options.target);
  const platform = normalizedString(options.platform) || "linux/amd64";
  const scope = options.scope ?? "image";
  const errors = [];
  const summary = {
    image: normalizedString(report?.ArtifactName) || options.expectedImage || "unknown",
    imageId: normalizedString(report?.Metadata?.ImageID),
    target,
    platform,
    scope,
    totalFindings: 0,
    unfixed: [],
    blockers: 0,
    remainingBlockers: [],
  };
  if (!target) errors.push("Target image wajib diisi");
  if (!platform) errors.push("Platform image wajib diisi");
  const shapeErrors = validateReportShape(report, options);
  errors.push(...shapeErrors);
  if (errors.length > 0) {
    return { ok: false, errors, summary };
  }
  const blockerList = [];
  if (report.Metadata?.OS?.EOSL === true) errors.push("Sistem operasi image sudah tidak didukung");

  for (const result of report.Results) {
    for (const vuln of result.Vulnerabilities ?? []) {
      summary.totalFindings += 1;
      const finding = {
        kind: "vulnerability",
        id: normalizedString(vuln.VulnerabilityID),
        packageName: normalizedString(vuln.PkgName),
        installedVersion: normalizedString(vuln.InstalledVersion),
        location: resultLocation(result, vuln),
        severity: normalizedString(vuln.Severity).toUpperCase(),
      };
      const fix = normalizedString(vuln.FixedVersion);
      if (!fix && ["affected", "will_not_fix", "fix_deferred"].includes(vuln.Status)) {
        summary.unfixed.push(finding);
        continue;
      }
      summary.blockers += 1;
      blockerList.push({
        ...finding,
        reason: fix ? "perbaikan tersedia: " + fix : "status perbaikan tidak terverifikasi",
      });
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
    else if (arg === "--scope") options.scope = argv[++index];
    else if (arg === "--summary") options.summary = argv[++index];
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new TrivyPolicyError(`Argumen tidak dikenal: ${arg}`);
  }
  return options;
}

function usage() {
  return [
    "Pemakaian: node scripts/ci/trivy-policy.mjs --image <tag> --image-id <sha256:...> --target <dockerfile#target> --platform <platform> [--report <file.json>] [--summary <file.json>]",
    "Untuk filesystem gunakan --scope fs --report <file.json>",
    "Tanpa --report, skrip menjalankan aquasec/trivy:0.77.0 image dan mengevaluasi laporan JSON lengkap.",
  ].join("\n");
}

function writeSummary(summary, result, targetPath) {
  const lines = [
    "## Kebijakan Trivy",
    "",
    "| Image | Target | Platform | Total | Belum ada perbaikan | Pemblokir |",
    "| --- | --- | --- | ---: | ---: | ---: |",
    `| \`${summary.image}\` | \`${summary.target}\` | \`${summary.platform}\` | ${String(summary.totalFindings)} | ${String(summary.unfixed.length)} | ${String(summary.blockers)} |`,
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
  if (summary.unfixed.length) {
    console.log("Temuan tanpa perbaikan (nonblokir):", JSON.stringify(summary.unfixed));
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
  if (options.scope === "fs") {
    if (!options.report) throw new TrivyPolicyError("--report wajib diisi");
    options.target = "filesystem";
  } else if (options.scope === "image") {
    if (!options.image) throw new TrivyPolicyError("--image wajib diisi");
    if (!options.target) throw new TrivyPolicyError("--target wajib diisi");
    if (!options.platform) throw new TrivyPolicyError("--platform wajib diisi");
    if (!options.expectedImageId) throw new TrivyPolicyError("--image-id wajib diisi");
  } else throw new TrivyPolicyError("Lingkup Trivy tidak valid");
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
      expectedImage: options.image,
      expectedImageId: options.expectedImageId,
      target: options.target,
      platform: options.platform,
      scope: options.scope,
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
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Kebijakan Trivy\n\nGagal: ${message}\n`);
    }
    process.exitCode = 1;
  }
}
