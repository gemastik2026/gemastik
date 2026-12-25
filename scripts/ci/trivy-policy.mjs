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
import { DockerfileParser } from "dockerfile-ast";

export const TRIVY_IMAGE = process.env.TRIVY_IMAGE ?? "aquasec/trivy:0.77.0";
const SEVERITIES = new Set(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const BASE_TAG_PATTERN = /^v?\d+\.\d+(?:\.\d+)?(?:[-._][A-Za-z0-9._-]+)?$/;
const BASE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const LIGHTRAG_VENDOR_ASSET_PATH =
  /^\/(?:opt\/venv|usr\/local)\/lib\/python3\.\d+\/site-packages\/lightrag\/api\/webui\/assets\/index-[A-Za-z0-9_-]+\.js$/;
const SENDGRID_TOKEN_FORMAT = /^SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const SENDGRID_REDACTED_LENGTH = 69;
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

function scalarString(value) {
  return value === undefined || value === null ? "" : String(value);
}

export function parseBaseImageReference(reference) {
  const value = normalizedString(reference);
  const at = value.lastIndexOf("@");
  if (at <= 0) throw new TrivyPolicyError("Base image wajib memakai digest sha256");
  const nameTag = value.slice(0, at);
  const digest = value.slice(at + 1);
  if (!BASE_DIGEST_PATTERN.test(digest)) {
    throw new TrivyPolicyError("Digest base image harus sha256 dengan 64 digit heksadesimal");
  }
  const colon = nameTag.lastIndexOf(":");
  if (colon <= nameTag.lastIndexOf("/")) {
    throw new TrivyPolicyError("Base image wajib memakai tag versi spesifik");
  }
  const name = nameTag.slice(0, colon);
  const tag = nameTag.slice(colon + 1);
  if (!name || !BASE_TAG_PATTERN.test(tag) || tag.toLowerCase() === "latest") {
    throw new TrivyPolicyError("Base image wajib memakai tag versi stabil yang spesifik");
  }
  return { reference: value, name, tag, digest };
}

export function validateBaseImageReference(reference) {
  try {
    parseBaseImageReference(reference);
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

export function resolveBaseImageReference(source, target = "") {
  const docker = DockerfileParser.parse(source);
  const stages = docker.getFROMs();
  if (stages.length === 0) throw new TrivyPolicyError("Dockerfile tidak memiliki instruksi FROM");
  const wanted = normalizedString(target).toLowerCase();
  let current =
    wanted && wanted !== "final"
      ? stages.find((stage) => normalizedString(stage.getBuildStage()).toLowerCase() === wanted)
      : stages.at(-1);
  if (!current) throw new TrivyPolicyError(`Tahap Dockerfile tidak ditemukan: ${target}`);
  const visited = new Set();
  for (;;) {
    const image = normalizedString(current.getImageName());
    const tag = normalizedString(current.getImageTag());
    const digest = normalizedString(current.getImageDigest());
    const dependency = stages.find(
      (stage) =>
        stage !== current &&
        normalizedString(stage.getBuildStage()).toLowerCase() === image.toLowerCase(),
    );
    if (dependency && !tag && !digest) {
      if (!image || visited.has(image.toLowerCase())) {
        throw new TrivyPolicyError("Rantai tahap dasar Dockerfile tidak valid");
      }
      visited.add(image.toLowerCase());
      current = dependency;
      continue;
    }
    const reference = `${image}:${tag}@${digest}`;
    parseBaseImageReference(reference);
    return reference;
  }
}

export function baseImageFromTarget(root, target) {
  const [dockerfile, stage = ""] = normalizedString(target).split("#");
  if (!dockerfile) throw new TrivyPolicyError("Target Dockerfile wajib diisi");
  const source = readFileSync(path.resolve(root, dockerfile), "utf8");
  return resolveBaseImageReference(source, stage === "final" ? "" : stage);
}

function baseReportMatchesReference(report, reference) {
  const parsed = parseBaseImageReference(reference);
  const candidates = [
    report.ArtifactName,
    ...(Array.isArray(report.Metadata?.RepoTags) ? report.Metadata.RepoTags : []),
    ...(Array.isArray(report.Metadata?.RepoDigests) ? report.Metadata.RepoDigests : []),
  ]
    .map(normalizedString)
    .filter(Boolean);
  return candidates.some((candidate) => candidate.includes(parsed.digest));
}

function vulnerabilityFinding(result, vuln) {
  return {
    kind: "vulnerability",
    id: normalizedString(vuln.VulnerabilityID),
    packageName: normalizedString(vuln.PkgName),
    installedVersion: normalizedString(vuln.InstalledVersion),
    location: resultLocation(result, vuln),
    severity: normalizedString(vuln.Severity).toUpperCase(),
  };
}

function vulnerabilityKey(finding) {
  return [finding.id, finding.packageName, finding.installedVersion, finding.location].join("|");
}

function secretFinding(result, secret) {
  return {
    kind: "secret",
    id: normalizedString(secret.RuleID) || "secret",
    location: resultLocation(result, secret),
    severity: normalizedString(secret.Severity).toUpperCase() || "UNKNOWN",
  };
}

function secretKey(result, secret, finding) {
  return [
    finding.id,
    finding.location,
    normalizedString(secret.Title),
    scalarString(secret.StartLine),
    scalarString(secret.EndLine),
  ].join("|");
}

function classifyFakerCountryCodeMatch(match) {
  // Trivy selalu menyensor bagian rahasia pada Match dan Code.Lines. Untuk
  // kandidat yang belum disensor (mis. fixture atau versi Trivy lain), seluruh
  // kandidat 69 karakter wajib berupa deret kode negara huruf besar Faker dan
  // bukan format token SendGrid asli `SG.<22 karakter>.<43 karakter>`.
  if (!match.includes("*")) {
    const candidate = /SG\.[A-Za-z0-9._-]{66}/i.exec(match)?.[0];
    if (!candidate || SENDGRID_TOKEN_FORMAT.test(candidate)) return null;
    if (!/^SG(?:\.[A-Z]{2}){22}\.$/.test(candidate)) return null;
    return {
      candidateKind: "faker-country-code-sequence",
      evidence:
        "kandidat 69 karakter tanpa sensor berupa deret kode negara ISO alpha-2 huruf besar Faker, bukan token SendGrid",
    };
  }
  const redactedRuns = match.match(/\*+/g) ?? [];
  if (redactedRuns.length !== 1 || redactedRuns[0].length !== SENDGRID_REDACTED_LENGTH) {
    return null;
  }
  const [prefix, suffix] = match.split(redactedRuns[0]);
  if (!/^(?:[A-Z]{2}\.){2,}$/.test(prefix)) return null;
  if (!/^[A-Z]{2}(?:\.[A-Z]{2})+$/.test(suffix)) return null;
  const maskedCountryCodes = SENDGRID_REDACTED_LENGTH / 3;
  if (!Number.isInteger(maskedCountryCodes) || maskedCountryCodes < 2) return null;
  return {
    candidateKind: "faker-country-code-sequence-masked",
    evidence:
      "69 karakter tersensor dikelilingi deret kode negara ISO alpha-2 huruf besar Faker (23 kode 3 karakter)",
  };
}

function verifiedVendorSecretFalsePositive(result, secret, finding) {
  if (finding.id !== "sendgrid-api-token") return null;
  const target = normalizedString(result?.Target).replace(/\\/g, "/");
  if (!LIGHTRAG_VENDOR_ASSET_PATH.test(target)) return null;
  const classification = classifyFakerCountryCodeMatch(normalizedString(secret.Match));
  if (!classification) return null;
  return {
    ...finding,
    reason: "false positive vendor terverifikasi (bukan kredensial)",
    classification,
  };
}

function misconfigurationFinding(result, misconfig) {
  return {
    kind: "misconfiguration",
    id: normalizedString(misconfig.ID) || normalizedString(misconfig.AVDID) || "misconfig",
    location: resultLocation(result, misconfig),
    severity: normalizedString(misconfig.Severity).toUpperCase() || "UNKNOWN",
  };
}

function misconfigurationKey(result, misconfig, finding) {
  return [
    finding.id,
    normalizedString(misconfig.AVDID),
    finding.location,
    normalizedString(misconfig.Title),
    normalizedString(misconfig.Message),
    scalarString(misconfig.CauseMetadata?.StartLine),
  ].join("|");
}

function collectBaseFindings(report) {
  const keys = { vulnerabilities: new Set(), secrets: new Set(), misconfigurations: new Set() };
  if (!report) return keys;
  for (const result of report.Results ?? []) {
    for (const vuln of result.Vulnerabilities ?? []) {
      keys.vulnerabilities.add(vulnerabilityKey(vulnerabilityFinding(result, vuln)));
    }
    for (const secret of result.Secrets ?? []) {
      const finding = secretFinding(result, secret);
      keys.secrets.add(secretKey(result, secret, finding));
    }
    for (const misconfig of result.Misconfigurations ?? []) {
      const finding = misconfigurationFinding(result, misconfig);
      keys.misconfigurations.add(misconfigurationKey(result, misconfig, finding));
    }
  }
  return keys;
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
  const baseImage = normalizedString(options.baseImage);
  const errors = [];
  const summary = {
    image: normalizedString(report?.ArtifactName) || options.expectedImage || "unknown",
    imageId: normalizedString(report?.Metadata?.ImageID),
    baseImage,
    baseImageId: normalizedString(options.baseReport?.Metadata?.ImageID),
    target,
    platform,
    scope,
    totalFindings: 0,
    baseInherited: [],
    vendorFalsePositives: [],
    unfixed: [],
    blockers: 0,
    remainingBlockers: [],
  };
  if (!target) errors.push("Target image wajib diisi");
  if (!platform) errors.push("Platform image wajib diisi");
  if (scope === "image") {
    if (baseImage) {
      errors.push(...validateBaseImageReference(baseImage));
    } else if (options.baseReport) {
      errors.push("Base image wajib diisi untuk klasifikasi temuan bawaan");
    }
  }
  const shapeErrors = validateReportShape(report, options);
  errors.push(...shapeErrors);
  let baseKeys = { vulnerabilities: new Set(), secrets: new Set(), misconfigurations: new Set() };
  if (scope === "image" && options.baseReport) {
    const baseErrors = validateReportShape(options.baseReport, { scope: "image" }).map(
      (error) => `Laporan base: ${error}`,
    );
    errors.push(...baseErrors);
    if (
      baseImage &&
      baseErrors.length === 0 &&
      !baseReportMatchesReference(options.baseReport, baseImage)
    ) {
      errors.push("Laporan base tidak cocok dengan base image yang diverifikasi");
    }
    if (baseErrors.length === 0) baseKeys = collectBaseFindings(options.baseReport);
  }
  if (errors.length > 0) {
    return { ok: false, errors, summary };
  }
  const blockerList = [];
  if (report.Metadata?.OS?.EOSL === true) errors.push("Sistem operasi image sudah tidak didukung");

  for (const result of report.Results) {
    for (const vuln of result.Vulnerabilities ?? []) {
      summary.totalFindings += 1;
      const finding = vulnerabilityFinding(result, vuln);
      if (scope === "image" && baseKeys.vulnerabilities.has(vulnerabilityKey(finding))) {
        summary.baseInherited.push({ ...finding, reason: "berasal dari image dasar" });
        continue;
      }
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
      const finding = secretFinding(result, secret);
      const key = secretKey(result, secret, finding);
      if (scope === "image" && baseKeys.secrets.has(key)) {
        summary.baseInherited.push({ ...finding, reason: "berasal dari image dasar" });
        continue;
      }
      const vendorFalsePositive =
        scope === "image" ? verifiedVendorSecretFalsePositive(result, secret, finding) : null;
      if (vendorFalsePositive) {
        summary.vendorFalsePositives.push(vendorFalsePositive);
        continue;
      }
      summary.blockers += 1;
      blockerList.push({ ...finding, reason: "rahasia selalu memblokir" });
    }
    for (const misconfig of result.Misconfigurations ?? []) {
      summary.totalFindings += 1;
      const finding = misconfigurationFinding(result, misconfig);
      const key = misconfigurationKey(result, misconfig, finding);
      if (scope === "image" && baseKeys.misconfigurations.has(key)) {
        summary.baseInherited.push({ ...finding, reason: "berasal dari image dasar" });
        continue;
      }
      summary.blockers += 1;
      blockerList.push({ ...finding, reason: "salah konfigurasi selalu memblokir" });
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
    else if (arg === "--base-image") options.baseImage = argv[++index];
    else if (arg === "--base-report") options.baseReport = argv[++index];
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
    "Pemakaian: node scripts/ci/trivy-policy.mjs --image <tag> --image-id <sha256:...> --target <dockerfile#target> --platform <platform> [--base-image <image:tag@sha256:...>] [--base-report <file.json>] [--report <file.json>] [--summary <file.json>]",
    "Untuk filesystem gunakan --scope fs --report <file.json>",
    "Tanpa --report, skrip menjalankan aquasec/trivy:0.77.0 image untuk image akhir dan image dasar yang terkunci tag+digest di Dockerfile.",
  ].join("\n");
}

function writeSummary(summary, result, targetPath) {
  const inheritedCounts = summary.baseInherited.reduce(
    (counts, finding) => {
      counts[finding.kind] = (counts[finding.kind] ?? 0) + 1;
      return counts;
    },
    { vulnerability: 0, secret: 0, misconfiguration: 0 },
  );
  const vendorFalsePositiveCounts = summary.vendorFalsePositives.reduce((counts, finding) => {
    counts[finding.id] = (counts[finding.id] ?? 0) + 1;
    return counts;
  }, {});
  const lines = ["## Kebijakan Trivy", ""];
  if (summary.scope === "image") {
    lines.push(`Image dasar terverifikasi: \`${summary.baseImage || "-"}\``, "");
  }
  lines.push(
    "| Image | Target | Platform | Total | Bawaan image dasar | FP vendor terverifikasi | Belum ada perbaikan | Pemblokir |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
    `| \`${summary.image}\` | \`${summary.target}\` | \`${summary.platform}\` | ${String(summary.totalFindings)} | ${String(summary.baseInherited.length)} | ${String(summary.vendorFalsePositives.length)} | ${String(summary.unfixed.length)} | ${String(summary.blockers)} |`,
    "",
    `Status: **${result.ok ? "lulus" : "gagal"}**`,
  );
  for (const blocker of summary.remainingBlockers.slice(0, 20)) {
    lines.push(
      `- ${blocker.kind} \`${blocker.id ?? "-"}\` ${blocker.packageName ? `paket \`${blocker.packageName}@${blocker.installedVersion}\`` : ""} di \`${blocker.location ?? "-"}\` (${blocker.severity}): ${blocker.reason}`,
    );
  }
  if (result.errors.length > 0) {
    lines.push("", "Galat kebijakan:");
    for (const error of result.errors) lines.push(`- ${error}`);
  }
  if (summary.baseInherited.length) {
    console.log(
      "Temuan bawaan image dasar (nonblokir):",
      JSON.stringify({ total: summary.baseInherited.length, ...inheritedCounts }),
    );
  }
  if (summary.vendorFalsePositives.length) {
    console.log(
      "Temuan false-positive vendor terverifikasi (nonblokir):",
      JSON.stringify({
        total: summary.vendorFalsePositives.length,
        ...vendorFalsePositiveCounts,
        classifications: summary.vendorFalsePositives.map((finding) => ({
          id: finding.id,
          location: finding.location,
          candidateKind: finding.classification?.candidateKind,
          evidence: finding.classification?.evidence,
        })),
      }),
    );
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
  let baseReportPath = options.baseReport;
  let baseImage = options.baseImage;
  let report;
  let baseReport;
  const cleanups = [];
  const parseReport = (filePath, label) => {
    if (!existsSync(filePath)) {
      throw new TrivyPolicyError(`${label} Trivy tidak ditemukan: ${filePath}`);
    }
    try {
      return JSON.parse(readFileSync(filePath, "utf8"));
    } catch (error) {
      throw new TrivyPolicyError(
        `Laporan Trivy bukan JSON valid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  try {
    if (options.scope === "image") {
      baseImage ??= baseImageFromTarget(process.cwd(), options.target);
      const baseErrors = validateBaseImageReference(baseImage);
      if (baseErrors.length > 0) throw new TrivyPolicyError(baseErrors.join("; "));
    }
    if (reportPath) report = parseReport(reportPath, "Laporan");
    if (baseReportPath) baseReport = parseReport(baseReportPath, "Laporan base");
    if (options.scope === "image" && !baseReportPath) {
      const baseScan = runTrivyScan({ image: baseImage });
      baseReportPath = baseScan.reportPath;
      cleanups.push(baseScan.cleanup);
      baseReport = parseReport(baseReportPath, "Laporan base");
    }
    if (!reportPath) {
      const scan = runTrivyScan({ image: options.image });
      reportPath = scan.reportPath;
      cleanups.push(scan.cleanup);
      report = parseReport(reportPath, "Laporan");
    }
    const result = evaluateTrivyReport(report, {
      expectedImage: options.image,
      expectedImageId: options.expectedImageId,
      target: options.target,
      platform: options.platform,
      scope: options.scope,
      baseImage: options.scope === "image" ? baseImage : undefined,
      baseReport,
    });
    writeSummary(result.summary, result, options.summary);
    if (!result.ok) process.exitCode = 1;
  } finally {
    for (const cleanup of cleanups) cleanup();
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
