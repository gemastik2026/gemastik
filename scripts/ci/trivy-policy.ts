import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { DockerfileParser } from "dockerfile-ast";

export const TRIVY_IMAGE = process.env["TRIVY_IMAGE"] ?? "aquasec/trivy:0.77.0";
const SEVERITIES = new Set(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const BASE_TAG_PATTERN = /^v?\d+\.\d+(?:\.\d+)?(?:[-._][A-Za-z0-9._-]+)?$/;
const BASE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const LIGHTRAG_VENDOR_ASSET_PATH =
  /^\/(?:opt\/venv|usr\/local)\/lib\/python3\.\d+\/site-packages\/lightrag\/api\/webui\/assets\/index-[A-Za-z0-9_-]+\.js$/;
const SENDGRID_TOKEN_FORMAT = /^SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;
const SENDGRID_REDACTED_LENGTH = 69;

export class TrivyPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrivyPolicyError";
  }
}

export interface ParsedBaseImageReference {
  reference: string;
  name: string;
  tag: string;
  digest: string;
}

export interface TrivyOptions {
  scope?: string | undefined;
  expectedImage?: string | undefined;
  expectedImageId?: string | undefined;
  target?: string | undefined;
  platform?: string | undefined;
  baseImage?: string | undefined;
  baseReport?: unknown;
  imageSrc?: string | undefined;
}

export interface TrivyShapeOptions {
  scope?: string | undefined;
  expectedImageId?: string | undefined;
  expectedImage?: string | undefined;
}

export interface VendorClassification {
  candidateKind: string;
  evidence: string;
}

export interface Finding {
  kind: "vulnerability" | "secret" | "misconfiguration";
  id: string;
  location: string;
  severity: string;
  packageName?: string | undefined;
  installedVersion?: string | undefined;
}

export interface ReportedFinding extends Finding {
  reason: string;
}

export interface VendorFalsePositiveFinding extends Finding {
  reason: string;
  classification: VendorClassification;
}

export interface TrivySummary {
  image: string;
  imageId: string;
  baseImage: string;
  baseImageId: string;
  target: string;
  platform: string;
  scope: string;
  totalFindings: number;
  baseInherited: ReportedFinding[];
  vendorFalsePositives: VendorFalsePositiveFinding[];
  unfixed: Finding[];
  blockers: number;
  remainingBlockers: ReportedFinding[];
}

export interface TrivyEvaluationResult {
  ok: boolean;
  errors: string[];
  summary: TrivySummary;
}

interface BaseFindingKeys {
  vulnerabilities: Set<string>;
  secrets: Set<string>;
  misconfigurations: Set<string>;
}

interface CliOptions {
  scope: string | undefined;
  image?: string | undefined;
  expectedImageId?: string | undefined;
  target?: string | undefined;
  platform?: string | undefined;
  baseImage?: string | undefined;
  baseReport?: string | undefined;
  report?: string | undefined;
  summary?: string | undefined;
  help?: boolean | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function textOutput(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function normalizedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function scalarString(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "";
}

function requireOption(value: string | undefined, message: string): string {
  if (!value) throw new TrivyPolicyError(message);
  return value;
}

export function parseBaseImageReference(reference: unknown): ParsedBaseImageReference {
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

export function validateBaseImageReference(reference: unknown): string[] {
  try {
    parseBaseImageReference(reference);
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

export function resolveBaseImageReference(source: string, target = ""): string {
  const docker = DockerfileParser.parse(source);
  const stages = docker.getFROMs();
  if (stages.length === 0) throw new TrivyPolicyError("Dockerfile tidak memiliki instruksi FROM");
  const wanted = normalizedString(target).toLowerCase();
  let current =
    wanted && wanted !== "final"
      ? stages.find((stage) => normalizedString(stage.getBuildStage()).toLowerCase() === wanted)
      : stages.at(-1);
  if (!current) throw new TrivyPolicyError(`Tahap Dockerfile tidak ditemukan: ${target}`);
  const visited = new Set<string>();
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

export function baseImageFromTarget(root: string, target: string): string {
  const [dockerfile, stage = ""] = normalizedString(target).split("#");
  if (!dockerfile) throw new TrivyPolicyError("Target Dockerfile wajib diisi");
  const source = readFileSync(path.resolve(root, dockerfile), "utf8");
  return resolveBaseImageReference(source, stage === "final" ? "" : stage);
}

function baseReportMatchesReference(report: unknown, reference: string): boolean {
  const parsed = parseBaseImageReference(reference);
  const metadata = isRecord(field(report, "Metadata")) ? field(report, "Metadata") : {};
  const repoMetadata = isRecord(metadata) ? metadata : {};
  const repoTags = repoMetadata["RepoTags"];
  const repoDigests = repoMetadata["RepoDigests"];
  const tagCandidates = isUnknownArray(repoTags) ? repoTags : [];
  const digestCandidates = isUnknownArray(repoDigests) ? repoDigests : [];
  const candidates = [field(report, "ArtifactName"), ...tagCandidates, ...digestCandidates]
    .map(normalizedString)
    .filter(Boolean);
  return candidates.some((candidate) => candidate.includes(parsed.digest));
}

function vulnerabilityFinding(result: unknown, vuln: unknown): Finding {
  return {
    kind: "vulnerability",
    id: normalizedString(field(vuln, "VulnerabilityID")),
    packageName: normalizedString(field(vuln, "PkgName")),
    installedVersion: normalizedString(field(vuln, "InstalledVersion")),
    location: resultLocation(result, vuln),
    severity: normalizedString(field(vuln, "Severity")).toUpperCase(),
  };
}

function vulnerabilityKey(finding: Finding): string {
  return [
    finding.id,
    finding.packageName ?? "",
    finding.installedVersion ?? "",
    finding.location,
  ].join("|");
}

function secretFinding(result: unknown, secret: unknown): Finding {
  return {
    kind: "secret",
    id: normalizedString(field(secret, "RuleID")) || "secret",
    location: resultLocation(result, secret),
    severity: normalizedString(field(secret, "Severity")).toUpperCase() || "UNKNOWN",
  };
}

function secretKey(_result: unknown, secret: unknown, finding: Finding): string {
  return [
    finding.id,
    finding.location,
    normalizedString(field(secret, "Title")),
    scalarString(field(secret, "StartLine")),
    scalarString(field(secret, "EndLine")),
  ].join("|");
}

function classifyFakerCountryCodeMatch(match: string): VendorClassification | null {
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
  const redactedRuns = [...match.matchAll(/\*+/g)].map((redacted) => redacted[0]);
  if (redactedRuns.length !== 1) return null;
  const redactedRun = redactedRuns[0];
  if (redactedRun === undefined || redactedRun.length !== SENDGRID_REDACTED_LENGTH) {
    return null;
  }
  const [prefix = "", suffix = ""] = match.split(redactedRun);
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

function verifiedVendorSecretFalsePositive(
  result: unknown,
  secret: unknown,
  finding: Finding,
): VendorFalsePositiveFinding | null {
  if (finding.id !== "sendgrid-api-token") return null;
  const target = normalizedString(field(result, "Target")).replace(/\\/g, "/");
  if (!LIGHTRAG_VENDOR_ASSET_PATH.test(target)) return null;
  const classification = classifyFakerCountryCodeMatch(normalizedString(field(secret, "Match")));
  if (!classification) return null;
  return {
    ...finding,
    reason: "false positive vendor terverifikasi (bukan kredensial)",
    classification,
  };
}

function misconfigurationFinding(result: unknown, misconfig: unknown): Finding {
  return {
    kind: "misconfiguration",
    id:
      normalizedString(field(misconfig, "ID")) ||
      normalizedString(field(misconfig, "AVDID")) ||
      "misconfig",
    location: resultLocation(result, misconfig),
    severity: normalizedString(field(misconfig, "Severity")).toUpperCase() || "UNKNOWN",
  };
}

function misconfigurationKey(_result: unknown, misconfig: unknown, finding: Finding): string {
  return [
    finding.id,
    normalizedString(field(misconfig, "AVDID")),
    finding.location,
    normalizedString(field(misconfig, "Title")),
    normalizedString(field(misconfig, "Message")),
    scalarString(field(field(misconfig, "CauseMetadata"), "StartLine")),
  ].join("|");
}

function collectBaseFindings(report: unknown): BaseFindingKeys {
  const keys: BaseFindingKeys = {
    vulnerabilities: new Set(),
    secrets: new Set(),
    misconfigurations: new Set(),
  };
  if (!isRecord(report)) return keys;
  const resultsRaw = report["Results"];
  const results = isUnknownArray(resultsRaw) ? resultsRaw : [];
  for (const result of results) {
    if (!isRecord(result)) continue;
    const vulnsRaw = result["Vulnerabilities"];
    const vulnerabilities = isUnknownArray(vulnsRaw) ? vulnsRaw : [];
    for (const vuln of vulnerabilities) {
      keys.vulnerabilities.add(vulnerabilityKey(vulnerabilityFinding(result, vuln)));
    }
    const secretsRaw = result["Secrets"];
    const secrets = isUnknownArray(secretsRaw) ? secretsRaw : [];
    for (const secret of secrets) {
      const finding = secretFinding(result, secret);
      keys.secrets.add(secretKey(result, secret, finding));
    }
    const misconfigsRaw = result["Misconfigurations"];
    const misconfigurations = isUnknownArray(misconfigsRaw) ? misconfigsRaw : [];
    for (const misconfig of misconfigurations) {
      const finding = misconfigurationFinding(result, misconfig);
      keys.misconfigurations.add(misconfigurationKey(result, misconfig, finding));
    }
  }
  return keys;
}

function resultLocation(result: unknown, entry: unknown): string {
  const target = normalizedString(field(result, "Target"));
  const packagePath = normalizedString(field(entry, "PkgPath"));
  if (packagePath && packagePath !== target) return `${target}:${packagePath}`;
  if (field(result, "Class") === "os-pkgs") {
    const osTarget = /^.*\s+\(([^()]+)\)$/.exec(target);
    if (osTarget) return osTarget[1] ?? target;
  }
  return target;
}

export function validateReportShape(report: unknown, options: TrivyShapeOptions = {}): string[] {
  const errors: string[] = [];
  if (!isRecord(report)) return ["Laporan Trivy harus berupa object"];
  const schemaVersion = report["SchemaVersion"];
  if (typeof schemaVersion !== "number" || !Number.isInteger(schemaVersion) || schemaVersion < 2) {
    errors.push("SchemaVersion laporan Trivy tidak valid");
  }
  const artifactName = normalizedString(report["ArtifactName"]);
  if (!artifactName) errors.push("ArtifactName laporan Trivy kosong");
  if (options.scope === "fs") {
    if (report["ArtifactType"] !== "repository") errors.push("Laporan filesystem wajib tersedia");
  } else if (report["ArtifactType"] !== "container_image") {
    const artifactType = report["ArtifactType"];
    const displayed =
      artifactType === undefined || artifactType === null ? "kosong" : scalarString(artifactType);
    errors.push(`ArtifactType harus container_image, ditemukan ${displayed}`);
  } else {
    const metadata = report["Metadata"];
    if (!isRecord(metadata)) {
      errors.push("Metadata laporan Trivy tidak valid");
    } else {
      if (!normalizedString(metadata["ImageID"])) {
        errors.push("Metadata.ImageID laporan Trivy kosong");
      }
      const repoTags = metadata["RepoTags"];
      if (repoTags !== undefined && repoTags !== null && !isUnknownArray(repoTags)) {
        errors.push("Metadata.RepoTags laporan Trivy tidak valid");
      }
    }
  }
  const resultsRaw = report["Results"];
  if (!isUnknownArray(resultsRaw) || resultsRaw.length === 0) {
    errors.push("Results laporan Trivy harus berupa array berisi hasil");
    return errors;
  }
  const results = resultsRaw;
  for (const [index, result] of results.entries()) {
    if (!isRecord(result)) {
      errors.push(`Results[${String(index)}] harus berupa object`);
      continue;
    }
    if (!normalizedString(result["Target"])) errors.push(`Results[${String(index)}].Target kosong`);
    for (const fieldName of ["Vulnerabilities", "Secrets", "Misconfigurations"]) {
      const value = result[fieldName];
      if (value !== undefined && !isUnknownArray(value)) {
        errors.push(`Results[${String(index)}].${fieldName} harus berupa array`);
      }
    }
    const vulnerabilitiesRaw = result["Vulnerabilities"];
    if (!isUnknownArray(vulnerabilitiesRaw)) continue;
    const vulnerabilities = vulnerabilitiesRaw;
    for (const [vulnIndex, vuln] of vulnerabilities.entries()) {
      if (!isRecord(vuln)) {
        errors.push(`Results[${String(index)}].Vulnerabilities[${String(vulnIndex)}] tidak valid`);
        continue;
      }
      for (const fieldName of ["VulnerabilityID", "PkgName", "InstalledVersion", "Severity"]) {
        if (!normalizedString(vuln[fieldName])) {
          errors.push(
            `Results[${String(index)}].Vulnerabilities[${String(vulnIndex)}].${fieldName} kosong`,
          );
        }
      }
      const fixedVersion = vuln["FixedVersion"];
      if (fixedVersion !== undefined && typeof fixedVersion !== "string") {
        errors.push("FixedVersion laporan Trivy tidak valid");
      }
      const severity = normalizedString(vuln["Severity"]);
      if (severity && !SEVERITIES.has(severity.toUpperCase())) {
        errors.push(
          `Results[${String(index)}].Vulnerabilities[${String(vulnIndex)}].Severity tidak dikenal`,
        );
      }
    }
  }
  const metadata = isRecord(report["Metadata"]) ? report["Metadata"] : {};
  if (options.expectedImageId) {
    if (normalizedString(metadata["ImageID"]) !== options.expectedImageId) {
      errors.push("Metadata.ImageID tidak cocok dengan image yang dibangun");
    }
  }
  if (options.expectedImage) {
    const tagsRaw = metadata["RepoTags"];
    const tags = isUnknownArray(tagsRaw) ? tagsRaw : [];
    if (artifactName !== options.expectedImage && !tags.includes(options.expectedImage)) {
      errors.push(
        `ArtifactName tidak cocok dengan image yang diharapkan: ${options.expectedImage}`,
      );
    }
  }
  return errors;
}

export function evaluateTrivyReport(
  report: unknown,
  options: TrivyOptions = {},
): TrivyEvaluationResult {
  const target = normalizedString(options.target);
  const platform = normalizedString(options.platform) || "linux/amd64";
  const scope = options.scope ?? "image";
  const baseImage = normalizedString(options.baseImage);
  const errors: string[] = [];
  const reportRecord = isRecord(report) ? report : {};
  const metadata = isRecord(reportRecord["Metadata"]) ? reportRecord["Metadata"] : {};
  const baseRecord = isRecord(options.baseReport) ? options.baseReport : {};
  const baseMetadata = isRecord(baseRecord["Metadata"]) ? baseRecord["Metadata"] : {};
  const summary: TrivySummary = {
    image: normalizedString(reportRecord["ArtifactName"]) || options.expectedImage || "unknown",
    imageId: normalizedString(metadata["ImageID"]),
    baseImage,
    baseImageId: normalizedString(baseMetadata["ImageID"]),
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
    } else if (options.baseReport !== undefined && options.baseReport !== null) {
      errors.push("Base image wajib diisi untuk klasifikasi temuan bawaan");
    }
  }
  const shapeErrors = validateReportShape(report, options);
  errors.push(...shapeErrors);
  let baseKeys: BaseFindingKeys = {
    vulnerabilities: new Set(),
    secrets: new Set(),
    misconfigurations: new Set(),
  };
  if (scope === "image" && options.baseReport !== undefined && options.baseReport !== null) {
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
  const blockerList: ReportedFinding[] = [];
  const os = isRecord(metadata["OS"]) ? metadata["OS"] : {};
  if (os["EOSL"] === true) errors.push("Sistem operasi image sudah tidak didukung");

  const resultsRaw = reportRecord["Results"];
  const results = isUnknownArray(resultsRaw) ? resultsRaw : [];
  for (const rawResult of results) {
    if (!isRecord(rawResult)) continue;
    const vulnerabilitiesRaw = rawResult["Vulnerabilities"];
    const vulnerabilities = isUnknownArray(vulnerabilitiesRaw) ? vulnerabilitiesRaw : [];
    for (const vuln of vulnerabilities) {
      summary.totalFindings += 1;
      const finding = vulnerabilityFinding(rawResult, vuln);
      if (scope === "image" && baseKeys.vulnerabilities.has(vulnerabilityKey(finding))) {
        summary.baseInherited.push({ ...finding, reason: "berasal dari image dasar" });
        continue;
      }
      const fix = normalizedString(field(vuln, "FixedVersion"));
      const status = field(vuln, "Status");
      if (
        !fix &&
        typeof status === "string" &&
        ["affected", "will_not_fix", "fix_deferred"].includes(status)
      ) {
        summary.unfixed.push(finding);
        continue;
      }
      summary.blockers += 1;
      blockerList.push({
        ...finding,
        reason: fix ? "perbaikan tersedia: " + fix : "status perbaikan tidak terverifikasi",
      });
    }
    const secretsRaw = rawResult["Secrets"];
    const secrets = isUnknownArray(secretsRaw) ? secretsRaw : [];
    for (const secret of secrets) {
      summary.totalFindings += 1;
      const finding = secretFinding(rawResult, secret);
      const key = secretKey(rawResult, secret, finding);
      if (scope === "image" && baseKeys.secrets.has(key)) {
        summary.baseInherited.push({ ...finding, reason: "berasal dari image dasar" });
        continue;
      }
      const vendorFalsePositive =
        scope === "image" ? verifiedVendorSecretFalsePositive(rawResult, secret, finding) : null;
      if (vendorFalsePositive) {
        summary.vendorFalsePositives.push(vendorFalsePositive);
        continue;
      }
      summary.blockers += 1;
      blockerList.push({ ...finding, reason: "rahasia selalu memblokir" });
    }
    const misconfigurationsRaw = rawResult["Misconfigurations"];
    const misconfigurations = isUnknownArray(misconfigurationsRaw) ? misconfigurationsRaw : [];
    for (const misconfig of misconfigurations) {
      summary.totalFindings += 1;
      const finding = misconfigurationFinding(rawResult, misconfig);
      const key = misconfigurationKey(rawResult, misconfig, finding);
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
    errors.push(`${String(summary.blockers)} temuan Trivy memblokir untuk ${summary.image}`);
  }
  return { ok: errors.length === 0 && summary.blockers === 0, errors, summary };
}

export function resolveDockerSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  const dockerHost = env["DOCKER_HOST"];
  if (dockerHost === undefined || dockerHost === "") return "/var/run/docker.sock";
  if (!dockerHost.startsWith("unix:///")) {
    throw new TrivyPolicyError(
      "DOCKER_HOST untuk pemindaian Trivy wajib berupa socket Unix absolut",
    );
  }
  const socketPath = dockerHost.slice("unix://".length);
  if (!path.isAbsolute(socketPath) || /[\0\r\n]/.test(socketPath)) {
    throw new TrivyPolicyError("Path socket Docker untuk Trivy tidak valid");
  }
  return socketPath;
}

export function runTrivyScan(options: { image: string; imageSrc?: string | undefined }): {
  reportPath: string;
  cleanup: () => void;
} {
  const socketPath = resolveDockerSocketPath();
  let socketOwner: { uid: number; gid: number };
  try {
    const socketStat = statSync(socketPath);
    if (!socketStat.isSocket()) {
      throw new TrivyPolicyError(`Path DOCKER_HOST bukan socket Unix: ${socketPath}`);
    }
    socketOwner = { uid: socketStat.uid, gid: socketStat.gid };
  } catch (error) {
    if (error instanceof TrivyPolicyError) throw error;
    throw new TrivyPolicyError(
      `Socket Docker untuk Trivy tidak tersedia: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const reportDir = mkdtempSync(path.join(tmpdir(), "trivy-policy-"));
  chownSync(reportDir, socketOwner.uid, socketOwner.gid);
  chmodSync(reportDir, 0o700);
  const reportPath = path.join(reportDir, "report.json");
  const containerReport = "/work/report.json";
  const cacheDirRaw = process.env["TRIVY_CACHE_DIR"];
  const cacheMountArgs: string[] = [];
  if (typeof cacheDirRaw === "string" && path.isAbsolute(cacheDirRaw)) {
    const cacheDir = path.resolve(cacheDirRaw);
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    chownSync(cacheDir, socketOwner.uid, socketOwner.gid);
    chmodSync(cacheDir, 0o700);
    cacheMountArgs.push("-e", "TRIVY_CACHE_DIR=/trivy-cache", "-v", `${cacheDir}:/trivy-cache`);
  }
  const args = [
    "run",
    "--rm",
    "-v",
    `${socketPath}:/var/run/docker.sock`,
    "-v",
    `${reportDir}:/work`,
    ...cacheMountArgs,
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
    options.imageSrc ?? "docker",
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
      : `${textOutput(result.stdout)}\n${textOutput(result.stderr)}`.trim().slice(-1000);
    throw new TrivyPolicyError(
      `Pemindaian Trivy gagal dijalankan: ${detail || `kode ${String(result.status)}`}`,
    );
  }
  if (!existsSync(reportPath)) {
    rmSync(reportDir, { recursive: true, force: true });
    throw new TrivyPolicyError("Laporan JSON Trivy tidak dihasilkan");
  }
  return {
    reportPath,
    cleanup: () => {
      rmSync(reportDir, { recursive: true, force: true });
    },
  };
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { scope: "image" };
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
    else throw new TrivyPolicyError(`Argumen tidak dikenal: ${String(arg)}`);
  }
  return options;
}

function usage(): string {
  return [
    "Pemakaian: node scripts/ci/trivy-policy.ts --image <tag> --image-id <sha256:...> --target <dockerfile#target> --platform <platform> [--base-image <image:tag@sha256:...>] [--base-report <file.json>] [--report <file.json>] [--summary <file.json>]",
    "Untuk filesystem gunakan --scope fs --report <file.json>",
    "Tanpa --report, skrip menjalankan aquasec/trivy:0.77.0 image untuk image akhir dan image dasar yang terkunci tag+digest di Dockerfile.",
  ].join("\n");
}

function writeSummary(
  summary: TrivySummary,
  result: { ok: boolean; errors: string[] },
  targetPath: string | undefined,
): void {
  const inheritedCounts = summary.baseInherited.reduce<Record<string, number>>(
    (counts, finding) => {
      counts[finding.kind] = (counts[finding.kind] ?? 0) + 1;
      return counts;
    },
    { vulnerability: 0, secret: 0, misconfiguration: 0 },
  );
  const vendorFalsePositiveCounts = summary.vendorFalsePositives.reduce<Record<string, number>>(
    (counts, finding) => {
      counts[finding.id] = (counts[finding.id] ?? 0) + 1;
      return counts;
    },
    {},
  );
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
      `- ${blocker.kind} \`${blocker.id}\` ${blocker.packageName ? `paket \`${blocker.packageName}@${blocker.installedVersion ?? ""}\`` : ""} di \`${blocker.location}\` (${blocker.severity}): ${blocker.reason}`,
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
          candidateKind: finding.classification.candidateKind,
          evidence: finding.classification.evidence,
        })),
      }),
    );
  }
  if (summary.unfixed.length) {
    console.log("Temuan tanpa perbaikan (nonblokir):", JSON.stringify(summary.unfixed));
  }
  const text = lines.join("\n") + "\n";
  const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
  if (summaryFile) appendFileSync(summaryFile, text);
  if (targetPath)
    writeFileSync(targetPath, JSON.stringify({ summary, errors: result.errors }, null, 2) + "\n");
  process.stdout.write(text);
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  const scope = options.scope;
  let target: string;
  let platform: string | undefined;
  let expectedImageId: string | undefined;
  let image: string | undefined;
  let reportPath: string | undefined = options.report;
  if (scope === "fs") {
    reportPath = requireOption(reportPath, "--report wajib diisi");
    target = "filesystem";
  } else if (scope === "image") {
    image = requireOption(options.image, "--image wajib diisi");
    target = requireOption(options.target, "--target wajib diisi");
    platform = requireOption(options.platform, "--platform wajib diisi");
    expectedImageId = requireOption(options.expectedImageId, "--image-id wajib diisi");
  } else {
    throw new TrivyPolicyError("Lingkup Trivy tidak valid");
  }
  let baseReportPath = options.baseReport;
  let baseImage = options.baseImage;
  let report: unknown;
  let baseReport: unknown;
  const cleanups: Array<() => void> = [];
  const parseReport = (filePath: string, label: string): unknown => {
    if (!existsSync(filePath)) {
      throw new TrivyPolicyError(`${label} Trivy tidak ditemukan: ${filePath}`);
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      return parsed;
    } catch (error) {
      throw new TrivyPolicyError(
        `Laporan Trivy bukan JSON valid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  try {
    if (scope === "image") {
      const resolvedBaseImage = baseImage ?? baseImageFromTarget(process.cwd(), target);
      baseImage = resolvedBaseImage;
      const baseErrors = validateBaseImageReference(resolvedBaseImage);
      if (baseErrors.length > 0) throw new TrivyPolicyError(baseErrors.join("; "));
    }
    if (reportPath) report = parseReport(reportPath, "Laporan");
    if (baseReportPath) baseReport = parseReport(baseReportPath, "Laporan base");
    if (scope === "image" && !baseReportPath) {
      const baseScan = runTrivyScan({
        image: requireOption(baseImage, "Base image wajib diisi"),
        imageSrc: "docker,remote",
      });
      baseReportPath = baseScan.reportPath;
      cleanups.push(baseScan.cleanup);
      baseReport = parseReport(baseReportPath, "Laporan base");
    }
    if (!reportPath) {
      const scan = runTrivyScan({
        image: requireOption(image, "--image wajib diisi"),
      });
      reportPath = scan.reportPath;
      cleanups.push(scan.cleanup);
      report = parseReport(reportPath, "Laporan");
    }
    const result = evaluateTrivyReport(report, {
      expectedImage: options.image,
      expectedImageId,
      target,
      platform,
      scope,
      baseImage: scope === "image" ? baseImage : undefined,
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
    const summaryFile = process.env["GITHUB_STEP_SUMMARY"];
    if (summaryFile) {
      appendFileSync(summaryFile, `## Kebijakan Trivy\n\nGagal: ${message}\n`);
    }
    process.exitCode = 1;
  }
}
