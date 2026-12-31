import { readFileSync } from "node:fs";
import path from "node:path";
import { BrokerError } from "./broker-request.ts";
import { isRecord, isUnknownArray } from "./util.ts";

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW_PATH_PATTERN = /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export type RepositoryPermission = "none" | "read" | "triage" | "write" | "maintain" | "admin";

const PERMISSION_LEVELS: readonly RepositoryPermission[] = [
  "none",
  "read",
  "triage",
  "write",
  "maintain",
  "admin",
];

function parseRepositoryPermission(value: unknown): RepositoryPermission | null {
  if (typeof value !== "string") return null;
  return PERMISSION_LEVELS.find((level) => level === value) ?? null;
}

export interface WorkflowRunCheckSpec {
  kind: "workflow_run";
  name: string;
  workflowName: string;
  workflowPath: string;
  event: "pull_request" | "workflow_run";
  publisherId: number;
  publisherLogin: string;
}

export interface CommitStatusCheckSpec {
  kind: "commit_status";
  name: string;
  context: string;
  creatorId: number;
  creatorLogin: string;
  workflowPath: string;
  targetRunPathPattern: string;
}

export type RequiredCheckSpec = WorkflowRunCheckSpec | CommitStatusCheckSpec;

export interface PreviewProxyPolicy {
  socketPath: string;
  tlsCertFile: string;
  tlsKeyFile: string;
  inactiveStatus: 404 | 410;
  revokedStatus: 404 | 410;
  allowedServices: readonly ["platform", "ppid-gateway"];
  upstreamTimeoutMs: number;
  revocationSweepMs: number;
}

export interface PreviewVmProfile {
  cpus: number;
  memoryMiB: number;
  gpuDeviceIds: readonly number[];
  diskGiB: number;
  egress: "restricted";
  isolatedModules: readonly ["qemu", "preview-http-channel"];
  allowHostDockerSocket: false;
  allowWritableSharedCache: false;
  allowProductionCredentials: false;
}

export interface PreviewIsolatedRequirements {
  realAiPlane: true;
  officialMigrations: true;
  uniqueCredentialsPerRun: true;
  uniqueDatabasePerRun: true;
  uniqueBucketPerRun: true;
  uniqueVolumePerRun: true;
  blockExternalSending: true;
  blockProductionMutation: true;
  disableFixturesMocksTestRunners: true;
}

export interface PreviewContract {
  schemaVersion: 2;
  repository: string;
  repositoryId: number;
  allowedRepositories: readonly string[];
  ownerActorIds: readonly number[];
  targetBranch: "staging";
  label: "preview";
  command: "/preview";
  requiredChecks: readonly RequiredCheckSpec[];
  permissions: {
    manage: readonly RepositoryPermission[];
    maintain: readonly RepositoryPermission[];
  };
  sessionTtlMs: number;
  extendTtlMs: number;
  maxSessionTtlMs: number;
  idleTimeoutMs: number;
  buildTimeoutMs: number;
  startupTimeoutMs: number;
  cleanupTimeoutMs: number;
  githubPollIntervalMs: number;
  previewDomain: string;
  previewPort: number;
  platformHostnameTemplate: string;
  ppidHostnameTemplate: string;
  environmentTemplate: string;
  proxy: PreviewProxyPolicy;
  vmProfile: PreviewVmProfile;
  isolatedRequirements: PreviewIsolatedRequirements;
}

function fail(message: string): never {
  throw new BrokerError(message);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} wajib berupa objek`);
  return value;
}

function assertExactKeys(
  record: Record<string, unknown>,
  expectedKeys: readonly string[],
  label: string,
): void {
  const expected = new Set(expectedKeys);
  for (const key of Object.keys(record)) {
    if (!expected.has(key)) fail(`${label} memuat field tidak dikenal: ${key}`);
  }
  for (const key of expectedKeys) {
    if (!Object.hasOwn(record, key)) fail(`${label} wajib memuat field: ${key}`);
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) fail(`${label} wajib berupa string`);
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") fail(`${label} wajib berupa boolean`);
  return value;
}

function requirePositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${label} wajib berupa bilangan bulat positif`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} wajib berupa bilangan bulat tidak negatif`);
  }
  return value;
}

function requireRepository(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (!REPOSITORY_PATTERN.test(text)) fail(`${label} tidak valid`);
  return text;
}

function requirePermissionList(value: unknown, label: string): RepositoryPermission[] {
  if (!isUnknownArray(value) || value.length === 0) fail(`${label} wajib berupa larik`);
  const result: RepositoryPermission[] = [];
  for (const entry of value) {
    const permission = parseRepositoryPermission(entry);
    if (permission === null) fail(`${label} memuat izin tidak dikenal`);
    if (!result.includes(permission)) result.push(permission);
  }
  return result;
}

function parseRequiredChecks(value: unknown): RequiredCheckSpec[] {
  if (!isUnknownArray(value) || value.length === 0) {
    fail("requiredChecks wajib berupa larik");
  }
  const checks: RequiredCheckSpec[] = [];
  for (const entry of value) {
    const record = requireRecord(entry, "requiredChecks");
    const kind = requireString(record["kind"], "requiredChecks.kind");
    if (kind === "workflow_run") {
      assertExactKeys(
        record,
        ["kind", "name", "workflowName", "workflowPath", "event", "publisherId", "publisherLogin"],
        "requiredChecks",
      );
      const event = requireString(record["event"], "requiredChecks.event");
      if (event !== "pull_request" && event !== "workflow_run") {
        fail("requiredChecks.event tidak valid");
      }
      const workflowPath = requireString(record["workflowPath"], "requiredChecks.workflowPath");
      if (!WORKFLOW_PATH_PATTERN.test(workflowPath)) {
        fail("requiredChecks.workflowPath tidak valid");
      }
      checks.push({
        kind: "workflow_run",
        name: requireString(record["name"], "requiredChecks.name"),
        workflowName: requireString(record["workflowName"], "requiredChecks.workflowName"),
        workflowPath,
        event,
        publisherId: requirePositiveInteger(record["publisherId"], "requiredChecks.publisherId"),
        publisherLogin: requireString(record["publisherLogin"], "requiredChecks.publisherLogin"),
      });
      continue;
    }
    if (kind === "commit_status") {
      assertExactKeys(
        record,
        [
          "kind",
          "name",
          "context",
          "creatorId",
          "creatorLogin",
          "workflowPath",
          "targetRunPathPattern",
        ],
        "requiredChecks",
      );
      const workflowPath = requireString(record["workflowPath"], "requiredChecks.workflowPath");
      const targetRunPathPattern = requireString(
        record["targetRunPathPattern"],
        "requiredChecks.targetRunPathPattern",
      );
      if (!WORKFLOW_PATH_PATTERN.test(workflowPath)) {
        fail("requiredChecks.workflowPath tidak valid");
      }
      if (!/^\/actions\/runs\/$/.test(targetRunPathPattern)) {
        fail("requiredChecks.targetRunPathPattern tidak valid");
      }
      checks.push({
        kind: "commit_status",
        name: requireString(record["name"], "requiredChecks.name"),
        context: requireString(record["context"], "requiredChecks.context"),
        creatorId: requirePositiveInteger(record["creatorId"], "requiredChecks.creatorId"),
        creatorLogin: requireString(record["creatorLogin"], "requiredChecks.creatorLogin"),
        workflowPath,
        targetRunPathPattern,
      });
      continue;
    }
    fail("requiredChecks.kind tidak dikenal");
  }
  const names = new Set(checks.map((check) => check.name));
  if (names.size !== checks.length) fail("requiredChecks memuat nama duplikat");
  const prValidation = checks.find((check) => check.name === "pr-validation");
  const trustedQuality = checks.find((check) => check.name === "trusted-quality-policy");
  if (!prValidation || !trustedQuality) {
    fail("requiredChecks wajib memuat pr-validation dan trusted-quality-policy");
  }
  if (prValidation.kind !== "workflow_run" || trustedQuality.kind !== "commit_status") {
    fail("Jenis pemeriksaan pr-validation dan trusted-quality-policy tidak valid");
  }
  return checks;
}

function parseProxy(value: unknown): PreviewProxyPolicy {
  const record = requireRecord(value, "proxy");
  assertExactKeys(
    record,
    [
      "socketPath",
      "tlsCertFile",
      "tlsKeyFile",
      "inactiveStatus",
      "revokedStatus",
      "allowedServices",
      "upstreamTimeoutMs",
      "revocationSweepMs",
    ],
    "proxy",
  );
  const inactiveStatus = record["inactiveStatus"];
  const revokedStatus = record["revokedStatus"];
  if (inactiveStatus !== 404 && inactiveStatus !== 410) fail("proxy.inactiveStatus tidak valid");
  if (revokedStatus !== 404 && revokedStatus !== 410) fail("proxy.revokedStatus tidak valid");
  const services = record["allowedServices"];
  if (
    !isUnknownArray(services) ||
    services.length !== 2 ||
    services[0] !== "platform" ||
    services[1] !== "ppid-gateway"
  ) {
    fail("proxy.allowedServices wajib hanya platform dan ppid-gateway");
  }
  const socketPath = requireString(record["socketPath"], "proxy.socketPath");
  if (socketPath !== "/run/gemastik-preview/web.sock") {
    fail("proxy.socketPath wajib /run/gemastik-preview/web.sock");
  }
  const tlsCertFile = requireString(record["tlsCertFile"], "proxy.tlsCertFile");
  const tlsKeyFile = requireString(record["tlsKeyFile"], "proxy.tlsKeyFile");
  if (
    !path.isAbsolute(tlsCertFile) ||
    !path.isAbsolute(tlsKeyFile) ||
    !tlsCertFile.startsWith("/etc/gemastik-preview/tls/") ||
    !tlsKeyFile.startsWith("/etc/gemastik-preview/tls/")
  ) {
    fail("Berkas TLS proxy wajib berada di /etc/gemastik-preview/tls");
  }
  return {
    socketPath,
    tlsCertFile,
    tlsKeyFile,
    inactiveStatus,
    revokedStatus,
    allowedServices: ["platform", "ppid-gateway"],
    upstreamTimeoutMs: requirePositiveInteger(
      record["upstreamTimeoutMs"],
      "proxy.upstreamTimeoutMs",
    ),
    revocationSweepMs: requirePositiveInteger(
      record["revocationSweepMs"],
      "proxy.revocationSweepMs",
    ),
  };
}

function parseVmProfile(value: unknown): PreviewVmProfile {
  const record = requireRecord(value, "vmProfile");
  assertExactKeys(
    record,
    [
      "cpus",
      "memoryMiB",
      "gpuDeviceIds",
      "diskGiB",
      "egress",
      "isolatedModules",
      "allowHostDockerSocket",
      "allowWritableSharedCache",
      "allowProductionCredentials",
    ],
    "vmProfile",
  );
  if (record["egress"] !== "restricted") fail("vmProfile.egress wajib restricted");
  const modules = record["isolatedModules"];
  if (
    !isUnknownArray(modules) ||
    modules.length !== 2 ||
    modules[0] !== "qemu" ||
    modules[1] !== "preview-http-channel"
  ) {
    fail("vmProfile.isolatedModules tidak valid");
  }
  if (!isUnknownArray(record["gpuDeviceIds"]) || record["gpuDeviceIds"].length === 0) {
    fail("vmProfile.gpuDeviceIds wajib terisi");
  }
  const gpuDeviceIds = record["gpuDeviceIds"].map((entry) =>
    requireNonNegativeInteger(entry, "vmProfile.gpuDeviceIds"),
  );
  if (requireBoolean(record["allowHostDockerSocket"], "vmProfile.allowHostDockerSocket")) {
    fail("vmProfile.allowHostDockerSocket wajib false");
  }
  if (requireBoolean(record["allowWritableSharedCache"], "vmProfile.allowWritableSharedCache")) {
    fail("vmProfile.allowWritableSharedCache wajib false");
  }
  if (
    requireBoolean(record["allowProductionCredentials"], "vmProfile.allowProductionCredentials")
  ) {
    fail("vmProfile.allowProductionCredentials wajib false");
  }
  return {
    cpus: requirePositiveInteger(record["cpus"], "vmProfile.cpus"),
    memoryMiB: requirePositiveInteger(record["memoryMiB"], "vmProfile.memoryMiB"),
    gpuDeviceIds,
    diskGiB: requirePositiveInteger(record["diskGiB"], "vmProfile.diskGiB"),
    egress: "restricted",
    isolatedModules: ["qemu", "preview-http-channel"],
    allowHostDockerSocket: false,
    allowWritableSharedCache: false,
    allowProductionCredentials: false,
  };
}

function parseIsolatedRequirements(value: unknown): PreviewIsolatedRequirements {
  const record = requireRecord(value, "isolatedRequirements");
  assertExactKeys(
    record,
    [
      "realAiPlane",
      "officialMigrations",
      "uniqueCredentialsPerRun",
      "uniqueDatabasePerRun",
      "uniqueBucketPerRun",
      "uniqueVolumePerRun",
      "blockExternalSending",
      "blockProductionMutation",
      "disableFixturesMocksTestRunners",
    ],
    "isolatedRequirements",
  );
  for (const key of Object.keys(record)) {
    if (record[key] !== true) fail(`isolatedRequirements.${key} wajib true`);
  }
  return {
    realAiPlane: true,
    officialMigrations: true,
    uniqueCredentialsPerRun: true,
    uniqueDatabasePerRun: true,
    uniqueBucketPerRun: true,
    uniqueVolumePerRun: true,
    blockExternalSending: true,
    blockProductionMutation: true,
    disableFixturesMocksTestRunners: true,
  };
}

export function validatePreviewContract(input: unknown): PreviewContract {
  const record = requireRecord(input, "Kontrak preview");
  assertExactKeys(
    record,
    [
      "schemaVersion",
      "repository",
      "repositoryId",
      "allowedRepositories",
      "ownerActorIds",
      "targetBranch",
      "label",
      "command",
      "requiredChecks",
      "permissions",
      "sessionTtlMs",
      "extendTtlMs",
      "maxSessionTtlMs",
      "idleTimeoutMs",
      "buildTimeoutMs",
      "startupTimeoutMs",
      "cleanupTimeoutMs",
      "githubPollIntervalMs",
      "previewDomain",
      "previewPort",
      "platformHostnameTemplate",
      "ppidHostnameTemplate",
      "environmentTemplate",
      "proxy",
      "vmProfile",
      "isolatedRequirements",
    ],
    "Kontrak preview",
  );
  if (record["schemaVersion"] !== 2) fail("schemaVersion kontrak preview wajib 2");
  const repository = requireRepository(record["repository"], "repository");
  const repositoryId = requirePositiveInteger(record["repositoryId"], "repositoryId");
  const allowedRaw = record["allowedRepositories"];
  if (!isUnknownArray(allowedRaw) || allowedRaw.length === 0) {
    fail("allowedRepositories wajib berupa larik");
  }
  const allowedRepositories = allowedRaw.map((entry) =>
    requireRepository(entry, "allowedRepositories"),
  );
  if (!allowedRepositories.includes(repository)) {
    fail("allowedRepositories wajib memuat repository utama");
  }
  const ownerRaw = record["ownerActorIds"];
  if (!isUnknownArray(ownerRaw) || ownerRaw.length !== 1) {
    fail("ownerActorIds wajib memuat tepat satu ID akun GitHub pemilik");
  }
  const ownerActorIds = ownerRaw.map((entry) => requirePositiveInteger(entry, "ownerActorIds"));
  if (record["targetBranch"] !== "staging") fail("targetBranch wajib staging");
  if (record["label"] !== "preview") fail("label wajib preview");
  if (record["command"] !== "/preview") fail("command wajib /preview");
  const permissionsRaw = requireRecord(record["permissions"], "permissions");
  assertExactKeys(permissionsRaw, ["manage", "maintain"], "permissions");
  const permissions = {
    manage: requirePermissionList(permissionsRaw["manage"], "permissions.manage"),
    maintain: requirePermissionList(permissionsRaw["maintain"], "permissions.maintain"),
  };
  const sessionTtlMs = requirePositiveInteger(record["sessionTtlMs"], "sessionTtlMs");
  const extendTtlMs = requirePositiveInteger(record["extendTtlMs"], "extendTtlMs");
  const maxSessionTtlMs = requirePositiveInteger(record["maxSessionTtlMs"], "maxSessionTtlMs");
  if (maxSessionTtlMs < sessionTtlMs || extendTtlMs > maxSessionTtlMs) {
    fail("Batas TTL preview tidak konsisten");
  }
  const previewDomain = requireString(record["previewDomain"], "previewDomain").toLowerCase();
  if (previewDomain !== "preview.localhost" || !HOSTNAME_PATTERN.test(previewDomain)) {
    fail("previewDomain wajib preview.localhost");
  }
  const previewPort = requirePositiveInteger(record["previewPort"], "previewPort");
  if (previewPort !== 13443) fail("previewPort wajib 13443");
  const platformHostnameTemplate = requireString(
    record["platformHostnameTemplate"],
    "platformHostnameTemplate",
  );
  const ppidHostnameTemplate = requireString(
    record["ppidHostnameTemplate"],
    "ppidHostnameTemplate",
  );
  if (
    !platformHostnameTemplate.includes("{pr}") ||
    !platformHostnameTemplate.includes("{domain}") ||
    !ppidHostnameTemplate.includes("{pr}") ||
    !ppidHostnameTemplate.includes("{domain}")
  ) {
    fail("Template hostname preview tidak valid");
  }
  const environmentTemplate = requireString(record["environmentTemplate"], "environmentTemplate");
  if (!/^preview-pr-\{pr\}$/.test(environmentTemplate)) {
    fail("environmentTemplate wajib preview-pr-{pr}");
  }
  return {
    schemaVersion: 2,
    repository,
    repositoryId,
    allowedRepositories,
    ownerActorIds,
    targetBranch: "staging",
    label: "preview",
    command: "/preview",
    requiredChecks: parseRequiredChecks(record["requiredChecks"]),
    permissions,
    sessionTtlMs,
    extendTtlMs,
    maxSessionTtlMs,
    idleTimeoutMs: requirePositiveInteger(record["idleTimeoutMs"], "idleTimeoutMs"),
    buildTimeoutMs: requirePositiveInteger(record["buildTimeoutMs"], "buildTimeoutMs"),
    startupTimeoutMs: requirePositiveInteger(record["startupTimeoutMs"], "startupTimeoutMs"),
    cleanupTimeoutMs: requirePositiveInteger(record["cleanupTimeoutMs"], "cleanupTimeoutMs"),
    githubPollIntervalMs: requirePositiveInteger(
      record["githubPollIntervalMs"],
      "githubPollIntervalMs",
    ),
    previewDomain,
    previewPort,
    platformHostnameTemplate,
    ppidHostnameTemplate,
    environmentTemplate,
    proxy: parseProxy(record["proxy"]),
    vmProfile: parseVmProfile(record["vmProfile"]),
    isolatedRequirements: parseIsolatedRequirements(record["isolatedRequirements"]),
  };
}

export function loadPreviewContract(file: string): PreviewContract {
  const resolved = path.resolve(file);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolved, "utf8").replace(/^\uFEFF/, "")) as unknown;
  } catch {
    fail("Kontrak preview tidak dapat dibaca");
  }
  return validatePreviewContract(parsed);
}

export function previewPlatformHostname(contract: PreviewContract, prNumber: number): string {
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0) fail("Nomor PR tidak valid");
  return contract.platformHostnameTemplate
    .replace("{pr}", String(prNumber))
    .replace("{domain}", contract.previewDomain)
    .toLowerCase();
}

export function previewPpidHostname(contract: PreviewContract, prNumber: number): string {
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0) fail("Nomor PR tidak valid");
  return contract.ppidHostnameTemplate
    .replace("{pr}", String(prNumber))
    .replace("{domain}", contract.previewDomain)
    .toLowerCase();
}

export function previewPlatformOrigin(contract: PreviewContract, prNumber: number): string {
  return `https://${previewPlatformHostname(contract, prNumber)}:${String(contract.previewPort)}`;
}

export function previewPpidOrigin(contract: PreviewContract, prNumber: number): string {
  return `https://${previewPpidHostname(contract, prNumber)}:${String(contract.previewPort)}`;
}

export function previewEnvironmentName(contract: PreviewContract, prNumber: number): string {
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0) fail("Nomor PR tidak valid");
  return contract.environmentTemplate.replace("{pr}", String(prNumber));
}

export function normalizeRepositoryPermission(value: unknown): RepositoryPermission {
  return parseRepositoryPermission(value) ?? "none";
}

export function permissionAllows(
  permissions: readonly RepositoryPermission[],
  actual: RepositoryPermission,
): boolean {
  return permissions.includes(actual);
}
