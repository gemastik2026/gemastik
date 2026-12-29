import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  fail,
  isRecord,
  requireArray,
  requireBoolean,
  requireChoice,
  requireCorrelationId,
  requireHexDigest,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requireRepository,
  requireSha,
  requireStrictPositiveInteger,
  requireString,
} from "./contracts.ts";

interface InventoryResource {
  kind: string;
  id: string;
}

interface InventoryManifest {
  schemaVersion: 1;
  kind: "inventory-manifest";
  count: number;
  resources: InventoryResource[];
  digest: string;
}

interface BuildResult {
  target: string;
  digest: string;
  imageId: string;
  platform: string | null;
}

interface SignedEvidence {
  payload: Record<string, unknown>;
  algorithm: "hmac-sha256";
  signature: string;
}

interface RawCleanupIdentity {
  runId: number;
  runAttempt: number;
  candidateSha: string;
  completedAt: string;
  cleanupAttempt: number;
  inventoryDigest: string;
  inventoryManifest?: InventoryManifest;
}

interface VerifiedCleanupEvidence {
  kind: "cleanup";
  version: 1 | 2;
  format: "supervisor" | "envelope";
  runId: number;
  runAttempt: number;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  completedAt: string;
  createdCount: number;
  remainingCount: number;
  cleanupAttempt?: number;
  inventoryDigest: string;
  inventoryManifest?: InventoryManifest | null;
  removedCount?: number;
  verified: true;
}

interface CleanupEvidencePayload {
  kind: "cleanup";
  version: 1;
  runId: number;
  runAttempt: number;
  cleanupAttempt: number;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  completedAt: string;
  residuals: string[];
  hostQuarantined: boolean;
  inventory: Record<string, unknown>;
}

interface FinalizerEvidence {
  kind: "finalizer-evidence";
  version: 2;
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  runKey: string;
  expectedMainSha: string;
  candidateSha: string;
  correlationId: string;
  mode: "warm" | "cold";
  promotionEnabled: boolean;
  jobId: number;
  runnerId: number;
  runnerRegistrationRemoved: true;
  cleanupEvidenceDigest: string;
  cleanup: {
    format: "supervisor" | "envelope";
    cleanupAttempt: number;
    cleanedAt: string;
    ok: true;
    residue: string[];
    protectedIntact: true;
    inventoryDigest: string;
    removedCount: number;
  };
  inventoryManifest: InventoryManifest;
  buildResults: BuildResult[];
  buildResultsDigest: string;
  stagingEvidenceDigest: string | null;
  finalizedAt: string;
  verified: true;
}

interface VerifiedFinalizerEvidence {
  kind: "finalizer-evidence";
  version: 2;
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  runKey: string;
  expectedMainSha: string;
  candidateSha: string;
  correlationId: string;
  mode: "warm" | "cold";
  promotionEnabled: boolean;
  jobId: number;
  runnerId: number;
  runnerRegistrationRemoved: true;
  cleanupEvidenceDigest: string;
  cleanupAttempt: number;
  cleanedAt: string;
  inventoryManifest: InventoryManifest;
  buildResults: BuildResult[];
  verified: true;
}

interface VerifyCleanupEvidenceOptions {
  envelope: unknown;
  secret: unknown;
  expected: unknown;
  now?: number | undefined;
  maxAgeSeconds?: unknown;
  maxFutureSkewSeconds?: number | undefined;
}

interface NormalizedCleanupExpected {
  runId: number;
  runAttempt: number;
  candidateSha: string;
  expectedMainSha: string;
  correlationId: string;
  repository?: string;
  repositoryId?: number;
  jobId?: number;
  runnerId?: number;
  mode?: "warm" | "cold";
  promotionEnabled?: boolean;
}

interface MakeCleanupEvidenceOptions {
  runId: unknown;
  runAttempt: unknown;
  candidateSha: unknown;
  expectedMainSha: unknown;
  correlationId: unknown;
  created?: unknown;
  completedAt?: unknown;
  cleanupAttempt?: unknown;
  inventoryOverrides?: Record<string, unknown> | undefined;
}

interface CreateFinalizerEvidenceOptions {
  cleanupEnvelope: unknown;
  secret: unknown;
  repository: unknown;
  repositoryId: unknown;
  runId: unknown;
  runAttempt: unknown;
  expectedMainSha: unknown;
  candidateSha: unknown;
  correlationId: unknown;
  mode: unknown;
  promotionEnabled: unknown;
  jobId: unknown;
  runnerId: unknown;
  runnerRegistrationRemoved?: unknown;
  buildResults?: unknown;
  stagingEvidence?: unknown;
  inventory?: unknown;
  finalizedAt?: unknown;
}

interface VerifyFinalizerEvidenceOptions {
  evidence: unknown;
  expected: unknown;
  cleanupEnvelope?: unknown;
  secret?: unknown;
  stageEvidence?: unknown;
}

type OptionalIdentityKey =
  | "repository"
  | "repositoryId"
  | "correlationId"
  | "mode"
  | "promotionEnabled"
  | "jobId"
  | "runnerId";

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("Nilai angka tidak dapat dikanonikalisasi");
    return JSON.stringify(value);
  }
  if (isUnknownArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  fail("Nilai tidak dapat direpresentasikan sebagai JSON kanonis");
}

export function evidenceDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function computeEvidenceDigest(value: unknown): string {
  return evidenceDigest(value);
}

export function verifyRawCleanupIdentity(
  envelopeInput: unknown,
  expectedInput: unknown,
): RawCleanupIdentity {
  const raw = isRecord(envelopeInput) ? envelopeInput : fail("Bukti cleanup tidak valid");
  const expected = isRecord(expectedInput) ? expectedInput : {};
  if (
    (raw["schemaVersion"] === 1 || raw["schemaVersion"] === 2) &&
    typeof raw["hmac"] === "string" &&
    raw["algorithm"] === undefined
  ) {
    const runId = requirePositiveInteger(raw["runId"], "cleanup.runId");
    const runAttempt = requirePositiveInteger(raw["runAttempt"], "cleanup.runAttempt");
    if (raw["runKey"] !== `${String(runId)}-${String(runAttempt)}`) {
      fail("runKey bukti cleanup tidak konsisten");
    }
    const candidateSha = requireSha(raw["sha"], "cleanup.sha");
    if (
      expected["runId"] !== undefined &&
      runId !== requirePositiveInteger(expected["runId"], "expected.runId")
    ) {
      fail("runId bukti cleanup tidak cocok");
    }
    if (
      expected["runAttempt"] !== undefined &&
      runAttempt !== requirePositiveInteger(expected["runAttempt"], "expected.runAttempt")
    ) {
      fail("runAttempt bukti cleanup tidak cocok");
    }
    if (
      expected["candidateSha"] !== undefined &&
      candidateSha !== requireSha(expected["candidateSha"], "expected.candidateSha")
    ) {
      fail("sha bukti cleanup tidak cocok");
    }
    if (
      expected["expectedMainSha"] !== undefined &&
      raw["expectedMainSha"] !== undefined &&
      raw["expectedMainSha"] !== requireSha(expected["expectedMainSha"], "expected.expectedMainSha")
    ) {
      fail("expectedMainSha bukti cleanup tidak cocok");
    }
    if (
      expected["correlationId"] !== undefined &&
      raw["correlationId"] !== undefined &&
      raw["correlationId"] !== requireCorrelationId(expected["correlationId"])
    ) {
      fail("correlationId bukti cleanup tidak cocok");
    }
    if (
      raw["residue"] !== undefined &&
      requireArray(raw["residue"], "cleanup.residue").length > 0
    ) {
      fail("Bukti cleanup masih memuat residu");
    }
    if (raw["ok"] === true && raw["protectedIntact"] !== true) {
      fail("Resource terproteksi tidak utuh");
    }
    return {
      runId,
      runAttempt,
      candidateSha,
      completedAt: requireString(raw["cleanedAt"], "cleanup.cleanedAt"),
      cleanupAttempt: requireNonNegativeInteger(raw["cleanupAttempt"], "cleanup.cleanupAttempt"),
      inventoryDigest: requireHexDigest(raw["inventoryDigest"], "cleanup.inventoryDigest"),
    };
  }
  const rawPayload = raw["payload"];
  const payload = isRecord(rawPayload) ? rawPayload : raw;
  if (payload["kind"] !== "cleanup" || payload["version"] !== 1) {
    fail("Jenis bukti cleanup tidak valid");
  }
  const runId = requirePositiveInteger(payload["runId"], "cleanup.runId");
  const runAttempt = requirePositiveInteger(payload["runAttempt"], "cleanup.runAttempt");
  const candidateSha = requireSha(payload["candidateSha"], "cleanup.candidateSha");
  if (
    expected["runId"] !== undefined &&
    runId !== requirePositiveInteger(expected["runId"], "expected.runId")
  ) {
    fail("runId bukti cleanup tidak cocok");
  }
  if (
    expected["runAttempt"] !== undefined &&
    runAttempt !== requirePositiveInteger(expected["runAttempt"], "expected.runAttempt")
  ) {
    fail("runAttempt bukti cleanup tidak cocok");
  }
  if (
    expected["candidateSha"] !== undefined &&
    candidateSha !== requireSha(expected["candidateSha"], "expected.candidateSha")
  ) {
    fail("candidateSha bukti cleanup tidak cocok");
  }
  const rawInventory = payload["inventory"];
  const inventory = isRecord(rawInventory) ? rawInventory : {};
  const created = requireArray(inventory["created"] ?? [], "inventory.created");
  const manifest = createInventoryManifest(created);
  return {
    runId,
    runAttempt,
    candidateSha,
    completedAt: requireString(payload["completedAt"], "cleanup.completedAt"),
    cleanupAttempt: requireNonNegativeInteger(
      payload["cleanupAttempt"] ?? 1,
      "cleanup.cleanupAttempt",
    ),
    inventoryDigest: manifest.digest,
    inventoryManifest: manifest,
  };
}

function hmacHex(payloadText: string, secret: unknown): string {
  return createHmac("sha256", requireString(secret, "secret")).update(payloadText).digest("hex");
}

function constantTimeHex(actual: unknown, expected: string, label: string): void {
  if (typeof actual !== "string" || !/^[0-9a-f]{64}$/.test(actual)) {
    fail(`${label} tidak valid`);
  }
  const left = Buffer.from(expected, "hex");
  const right = Buffer.from(actual, "hex");
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    fail(`${label} tidak cocok`);
  }
}

function signatureFor(payload: unknown, secret: unknown): string {
  return hmacHex(canonicalJson(payload), secret);
}

export function signEvidence(payload: unknown, secret: unknown): SignedEvidence {
  if (!isRecord(payload)) fail("Payload bukti harus berupa objek");
  const signature = signatureFor(payload, secret);
  return { payload, algorithm: "hmac-sha256", signature };
}

export function verifySignedEvidence(
  envelopeInput: unknown,
  secret: unknown,
): Record<string, unknown> {
  const envelope = isRecord(envelopeInput) ? envelopeInput : fail("Amplop bukti tidak valid");
  if (envelope["algorithm"] !== "hmac-sha256") fail("Algoritma bukti tidak didukung");
  const payloadValue = envelope["payload"];
  if (!isRecord(payloadValue)) fail("Payload bukti tidak valid");
  const expected = signatureFor(payloadValue, secret);
  const actual = requireString(envelope["signature"], "signature");
  constantTimeHex(actual, expected, "Tanda tangan bukti");
  return payloadValue;
}

export function createInventoryManifest(resourcesInput: unknown): InventoryManifest {
  const resourcesRaw = requireArray(resourcesInput, "inventory.resources");
  const normalized: InventoryResource[] = resourcesRaw.map((entry, index) => {
    if (typeof entry === "string") {
      const text = requireString(entry, `inventory.resources[${String(index)}]`);
      const separator = text.indexOf(":");
      if (separator > 0 && separator < text.length - 1) {
        return { kind: text.slice(0, separator), id: text.slice(separator + 1) };
      }
      return { kind: "resource", id: text };
    }
    if (!isRecord(entry)) fail(`Entri inventaris #${String(index)} tidak valid`);
    return {
      kind: requireString(entry["kind"], `inventory.resources[${String(index)}].kind`),
      id: requireString(entry["id"], `inventory.resources[${String(index)}].id`),
    };
  });
  const seen = new Set<string>();
  for (const entry of normalized) {
    const key = `${entry.kind}\u0000${entry.id}`;
    if (seen.has(key)) fail(`Resource inventaris duplikat: ${entry.kind}:${entry.id}`);
    seen.add(key);
  }
  normalized.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind.localeCompare(right.kind);
    return left.id.localeCompare(right.id);
  });
  return {
    schemaVersion: 1,
    kind: "inventory-manifest",
    count: normalized.length,
    resources: normalized,
    digest: createHash("sha256").update(canonicalJson(normalized)).digest("hex"),
  };
}

export function verifyInventoryManifest(
  manifestInput: unknown,
  expectedInput?: unknown,
): InventoryManifest {
  const manifest = isRecord(manifestInput)
    ? manifestInput
    : fail("Manifest inventaris tidak valid");
  if (manifest["schemaVersion"] !== 1) fail("Versi manifest inventaris tidak didukung");
  if (manifest["kind"] !== "inventory-manifest") fail("Jenis manifest inventaris tidak cocok");
  const resources = requireArray(manifest["resources"], "inventoryManifest.resources");
  const expected = createInventoryManifest(resources);
  const count = requireNonNegativeInteger(manifest["count"], "inventoryManifest.count");
  if (count !== expected.count) fail("Jumlah resource manifest inventaris tidak cocok");
  const digest = requireHexDigest(manifest["digest"], "inventoryManifest.digest");
  if (digest !== expected.digest) fail("Digest manifest inventaris tidak cocok");
  if (expectedInput !== undefined) {
    const expectedManifest = isRecord(expectedInput)
      ? verifyInventoryManifest(expectedInput)
      : createInventoryManifest(expectedInput);
    if (expectedManifest.digest !== expected.digest) {
      fail("Manifest inventaris tidak cocok dengan ekspektasi");
    }
  }
  return expected;
}

function assertOptionalIdentity(
  raw: Record<string, unknown>,
  expected: NormalizedCleanupExpected,
  key: OptionalIdentityKey,
  aliases: readonly string[] = [],
): void {
  const rawValue: unknown =
    raw[key] ?? aliases.map((alias) => raw[alias]).find((value) => value !== undefined);
  const expectedValue: unknown = expected[key];
  if (rawValue === undefined) return;
  if (expectedValue !== undefined && rawValue !== expectedValue) {
    fail(`${key} bukti cleanup tidak cocok`);
  }
}

function verifySupervisorCleanupEvidence(
  raw: Record<string, unknown>,
  secret: unknown,
  expected: NormalizedCleanupExpected,
): VerifiedCleanupEvidence {
  if (
    (raw["schemaVersion"] !== 1 && raw["schemaVersion"] !== 2) ||
    typeof raw["runId"] !== "string" ||
    typeof raw["runAttempt"] !== "string" ||
    typeof raw["runKey"] !== "string" ||
    typeof raw["sha"] !== "string" ||
    typeof raw["cleanupAttempt"] !== "number" ||
    typeof raw["cleanedAt"] !== "string" ||
    typeof raw["ok"] !== "boolean" ||
    !isUnknownArray(raw["residue"]) ||
    typeof raw["protectedIntact"] !== "boolean" ||
    typeof raw["inventoryDigest"] !== "string" ||
    typeof raw["removedCount"] !== "number" ||
    typeof raw["hmac"] !== "string"
  ) {
    fail("Format bukti cleanup supervisor tidak valid");
  }
  const residueRaw = raw["residue"];
  if (!isUnknownArray(residueRaw)) fail("Format bukti cleanup supervisor tidak valid");
  if (residueRaw.some((item) => typeof item !== "string")) {
    fail("Residu bukti cleanup supervisor tidak valid");
  }
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "hmac") continue;
    payload[key] = value;
  }
  const expectedHmac = hmacHex(JSON.stringify(payload), secret);
  constantTimeHex(raw["hmac"], expectedHmac, "HMAC bukti cleanup");
  const runId = requirePositiveInteger(payload["runId"], "cleanup.runId");
  if (runId !== requirePositiveInteger(expected.runId, "expected.runId")) {
    fail("runId bukti cleanup tidak cocok");
  }
  const runAttempt = requirePositiveInteger(payload["runAttempt"], "cleanup.runAttempt");
  if (runAttempt !== requirePositiveInteger(expected.runAttempt, "expected.runAttempt")) {
    fail("runAttempt bukti cleanup tidak cocok");
  }
  if (payload["runKey"] !== `${String(payload["runId"])}-${String(payload["runAttempt"])}`) {
    fail("runKey bukti cleanup tidak konsisten");
  }
  const sha = requireSha(payload["sha"], "cleanup.sha");
  if (sha !== requireSha(expected.candidateSha, "expected.candidateSha")) {
    fail("sha bukti cleanup tidak cocok");
  }
  if (
    payload["expectedMainSha"] !== undefined &&
    payload["expectedMainSha"] !== requireSha(expected.expectedMainSha, "expected.expectedMainSha")
  ) {
    fail("expectedMainSha bukti cleanup tidak cocok");
  }
  assertOptionalIdentity(payload, expected, "repository");
  assertOptionalIdentity(payload, expected, "repositoryId");
  assertOptionalIdentity(payload, expected, "correlationId");
  assertOptionalIdentity(payload, expected, "mode");
  assertOptionalIdentity(payload, expected, "promotionEnabled");
  assertOptionalIdentity(payload, expected, "jobId");
  assertOptionalIdentity(payload, expected, "runnerId");
  if (
    payload["runnerRegistrationRemoved"] !== undefined &&
    payload["runnerRegistrationRemoved"] !== true
  ) {
    fail("Penghapusan registrasi runner JIT tidak terbukti");
  }
  if (payload["jobId"] !== undefined) requirePositiveInteger(payload["jobId"], "cleanup.jobId");
  if (payload["runnerId"] !== undefined)
    requirePositiveInteger(payload["runnerId"], "cleanup.runnerId");
  const inventoryDigest = requireHexDigest(payload["inventoryDigest"], "cleanup.inventoryDigest");
  let inventoryManifest: InventoryManifest | null = null;
  if (payload["inventoryManifest"] !== undefined) {
    inventoryManifest = verifyInventoryManifest(payload["inventoryManifest"]);
  }
  const cleanupAttempt = payload["cleanupAttempt"];
  if (typeof cleanupAttempt !== "number") fail("Format bukti cleanup supervisor tidak valid");
  if (cleanupAttempt < 1) fail("cleanupAttempt bukti cleanup tidak valid");
  const cleanedAt = payload["cleanedAt"];
  if (typeof cleanedAt !== "string") fail("Format bukti cleanup supervisor tidak valid");
  if (!Number.isFinite(Date.parse(cleanedAt))) fail("Waktu bukti cleanup tidak valid");
  if (payload["ok"] !== true) fail("Bukti cleanup menandai kegagalan");
  const residue = payload["residue"];
  if (!isUnknownArray(residue)) fail("Format bukti cleanup supervisor tidak valid");
  if (residue.length > 0) fail("Bukti cleanup masih memuat residu");
  if (payload["protectedIntact"] !== true) fail("Resource terproteksi tidak utuh");
  const removedCount = payload["removedCount"];
  if (typeof removedCount !== "number") fail("Format bukti cleanup supervisor tidak valid");
  return {
    kind: "cleanup",
    version: 2,
    format: "supervisor",
    runId,
    runAttempt,
    candidateSha: sha,
    expectedMainSha: requireSha(expected.expectedMainSha, "expected.expectedMainSha"),
    correlationId: requireCorrelationId(expected.correlationId),
    completedAt: cleanedAt,
    createdCount: removedCount,
    remainingCount: 0,
    cleanupAttempt,
    inventoryDigest,
    inventoryManifest,
    removedCount,
    verified: true,
  };
}

export function verifyCleanupEvidence({
  envelope,
  secret,
  expected,
  now,
  maxAgeSeconds,
  maxFutureSkewSeconds = 300,
}: VerifyCleanupEvidenceOptions): VerifiedCleanupEvidence {
  const raw = isRecord(envelope) ? envelope : fail("Bukti cleanup tidak valid");
  const secretText = requireString(secret, "secret");
  const expectedRecord = isRecord(expected)
    ? expected
    : fail("Ekspektasi bukti cleanup tidak valid");
  const normalizeExpected: NormalizedCleanupExpected = {
    runId: requirePositiveInteger(expectedRecord["runId"], "expected.runId"),
    runAttempt: requirePositiveInteger(expectedRecord["runAttempt"], "expected.runAttempt"),
    candidateSha: requireSha(expectedRecord["candidateSha"], "expected.candidateSha"),
    expectedMainSha: requireSha(expectedRecord["expectedMainSha"], "expected.expectedMainSha"),
    correlationId: requireCorrelationId(expectedRecord["correlationId"]),
    ...(expectedRecord["repository"] !== undefined
      ? { repository: requireRepository(expectedRecord["repository"], "expected.repository") }
      : {}),
    ...(expectedRecord["repositoryId"] !== undefined
      ? {
          repositoryId: requirePositiveInteger(
            expectedRecord["repositoryId"],
            "expected.repositoryId",
          ),
        }
      : {}),
    ...(expectedRecord["jobId"] !== undefined
      ? { jobId: requirePositiveInteger(expectedRecord["jobId"], "expected.jobId") }
      : {}),
    ...(expectedRecord["runnerId"] !== undefined
      ? { runnerId: requirePositiveInteger(expectedRecord["runnerId"], "expected.runnerId") }
      : {}),
    ...(expectedRecord["mode"] !== undefined
      ? { mode: requireChoice(expectedRecord["mode"], ["warm", "cold"], "expected.mode") }
      : {}),
    ...(expectedRecord["promotionEnabled"] !== undefined
      ? {
          promotionEnabled: requireBoolean(
            expectedRecord["promotionEnabled"],
            "expected.promotionEnabled",
          ),
        }
      : {}),
  };
  if (
    (raw["schemaVersion"] === 1 || raw["schemaVersion"] === 2) &&
    typeof raw["hmac"] === "string" &&
    raw["algorithm"] === undefined
  ) {
    const result = verifySupervisorCleanupEvidence(raw, secretText, normalizeExpected);
    if (maxAgeSeconds !== undefined) {
      const cleanedMs = Date.parse(result.completedAt);
      const nowMs = now ?? Date.now();
      if (cleanedMs > nowMs + maxFutureSkewSeconds * 1000) {
        fail("Waktu bukti cleanup berada di masa depan");
      }
      if (nowMs - cleanedMs > requireNonNegativeInteger(maxAgeSeconds, "maxAgeSeconds") * 1000) {
        fail("Bukti cleanup kedaluwarsa");
      }
    }
    return result;
  }
  const payload = verifySignedEvidence(raw, secretText);
  if (payload["kind"] !== "cleanup") fail("Jenis bukti bukan cleanup");
  if (payload["version"] !== 1) fail("Versi bukti cleanup tidak didukung");
  const runId = requirePositiveInteger(payload["runId"], "cleanup.runId");
  if (runId !== normalizeExpected.runId) fail("runId bukti cleanup tidak cocok");
  const runAttempt = requirePositiveInteger(payload["runAttempt"], "cleanup.runAttempt");
  if (runAttempt !== normalizeExpected.runAttempt) fail("runAttempt bukti cleanup tidak cocok");
  const candidateSha = requireSha(payload["candidateSha"], "cleanup.candidateSha");
  if (candidateSha !== normalizeExpected.candidateSha) {
    fail("candidateSha bukti cleanup tidak cocok");
  }
  const expectedMainSha = requireSha(payload["expectedMainSha"], "cleanup.expectedMainSha");
  if (expectedMainSha !== normalizeExpected.expectedMainSha) {
    fail("expectedMainSha bukti cleanup tidak cocok");
  }
  const correlationId = requireCorrelationId(payload["correlationId"]);
  if (correlationId !== normalizeExpected.correlationId) {
    fail("correlationId bukti cleanup tidak cocok");
  }
  const completedAt = requireString(payload["completedAt"], "cleanup.completedAt");
  const completedMs = Date.parse(completedAt);
  if (!Number.isFinite(completedMs)) fail("Waktu bukti cleanup tidak valid");
  if (maxAgeSeconds !== undefined) {
    const nowMs = now ?? Date.now();
    if (completedMs > nowMs + maxFutureSkewSeconds * 1000) {
      fail("Waktu bukti cleanup berada di masa depan");
    }
    if (nowMs - completedMs > requireNonNegativeInteger(maxAgeSeconds, "maxAgeSeconds") * 1000) {
      fail("Bukti cleanup kedaluwarsa");
    }
  }
  const inventoryRaw = payload["inventory"];
  const inventory = isRecord(inventoryRaw)
    ? inventoryRaw
    : fail("Inventaris bukti cleanup tidak valid");
  const created = requireArray(inventory["created"], "inventory.created").map((entry) =>
    requireString(entry, "inventory.created"),
  );
  if (new Set(created).size !== created.length) fail("inventory.created duplikat");
  const remaining = requireArray(inventory["remaining"], "inventory.remaining").map((entry) =>
    requireString(entry, "inventory.remaining"),
  );
  if (new Set(remaining).size !== remaining.length) fail("inventory.remaining duplikat");
  if (remaining.length > 0) fail(`Residu resource cleanup masih ada: ${remaining.join(", ")}`);
  const residuals = requireArray(payload["residuals"], "cleanup.residuals");
  if (residuals.length > 0) fail("Bukti cleanup memuat residu");
  if (inventory["protectedResourcesIntact"] !== true) fail("Resource produksi tidak terbukti utuh");
  if (inventory["cacheTrustedIntact"] !== true) fail("Cache tepercaya tidak terbukti utuh");
  if (inventory["runnerRegistrationRemoved"] !== true) {
    fail("Registrasi runner JIT tidak terbukti dihapus");
  }
  if (inventory["workDirectoriesRemoved"] !== true) fail("Direktori kerja tidak terbukti dihapus");
  if (inventory["credentialsRevoked"] !== true) fail("Kredensial sementara tidak terbukti dicabut");
  if (inventory["protectedResourcesVerified"] !== true) {
    fail("Verifikasi resource produksi tidak tersedia");
  }
  if (payload["hostQuarantined"] === true) fail("Host sedang dikarantina");
  if (payload["hostQuarantined"] !== false) fail("Status karantina host tidak valid");
  return {
    kind: "cleanup",
    version: 1,
    format: "envelope",
    runId,
    runAttempt,
    candidateSha,
    expectedMainSha,
    correlationId,
    completedAt,
    createdCount: created.length,
    remainingCount: 0,
    inventoryDigest: createInventoryManifest(created).digest,
    inventoryManifest: createInventoryManifest(created),
    verified: true,
  };
}

export function makeCleanupEvidence({
  runId,
  runAttempt,
  candidateSha,
  expectedMainSha,
  correlationId,
  created = [],
  completedAt = new Date().toISOString(),
  cleanupAttempt = 1,
  inventoryOverrides = {},
}: MakeCleanupEvidenceOptions): CleanupEvidencePayload {
  const inventory: Record<string, unknown> = {
    created: requireArray(created, "created").map((entry) => requireString(entry, "created")),
    remaining: [],
    protectedResourcesIntact: true,
    protectedResourcesVerified: true,
    cacheTrustedIntact: true,
    runnerRegistrationRemoved: true,
    workDirectoriesRemoved: true,
    credentialsRevoked: true,
    ...inventoryOverrides,
  };
  return {
    kind: "cleanup",
    version: 1,
    runId: requirePositiveInteger(runId, "runId"),
    runAttempt: requirePositiveInteger(runAttempt, "runAttempt"),
    cleanupAttempt: requirePositiveInteger(cleanupAttempt, "cleanupAttempt"),
    candidateSha: requireSha(candidateSha, "candidateSha"),
    expectedMainSha: requireSha(expectedMainSha, "expectedMainSha"),
    correlationId: requireCorrelationId(correlationId),
    completedAt: requireString(completedAt, "completedAt"),
    residuals: [],
    hostQuarantined: false,
    inventory,
  };
}

function normalizeBuildResults(buildResults: unknown): BuildResult[] {
  if (!isUnknownArray(buildResults)) fail("Hasil build finalizer wajib tersedia");
  if (buildResults.length === 0) {
    fail("Hasil build finalizer wajib tersedia");
  }
  const byTarget = new Map<string, BuildResult>();
  for (const entry of buildResults) {
    if (!isRecord(entry)) fail("Entri hasil build finalizer tidak valid");
    const target = requireString(entry["target"], "buildResult.target");
    if (byTarget.has(target)) fail(`Target hasil build duplikat: ${target}`);
    const digest = requireString(entry["digest"], `buildResult.${target}.digest`);
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
      fail(`Digest hasil build tidak valid: ${target}`);
    }
    byTarget.set(target, {
      target,
      digest,
      imageId:
        entry["imageId"] === undefined
          ? digest
          : requireString(entry["imageId"], `buildResult.${target}.imageId`),
      platform:
        entry["platform"] === undefined
          ? null
          : requireString(entry["platform"], `buildResult.${target}.platform`),
    });
  }
  return [...byTarget.values()].sort((left, right) => left.target.localeCompare(right.target));
}

function normalizeInventoryInput(inventoryInput: unknown): InventoryManifest {
  if (inventoryInput === undefined || inventoryInput === null) {
    fail("Manifest inventaris finalizer wajib tersedia");
  }
  if (isRecord(inventoryInput) && inventoryInput["kind"] === "inventory-manifest") {
    return verifyInventoryManifest(inventoryInput);
  }
  return createInventoryManifest(inventoryInput);
}

export function createFinalizerEvidence({
  cleanupEnvelope,
  secret,
  repository,
  repositoryId,
  runId,
  runAttempt,
  expectedMainSha,
  candidateSha,
  correlationId,
  mode,
  promotionEnabled,
  jobId,
  runnerId,
  runnerRegistrationRemoved = true,
  buildResults,
  stagingEvidence,
  inventory,
  finalizedAt = new Date().toISOString(),
}: CreateFinalizerEvidenceOptions): FinalizerEvidence {
  const repo = requireRepository(repository, "repository");
  const repoId = requirePositiveInteger(repositoryId, "repository_id");
  const run = requirePositiveInteger(runId, "run_id");
  const attempt = requirePositiveInteger(runAttempt, "run_attempt");
  const mainSha = requireSha(expectedMainSha, "expected_main_sha");
  const candidate = requireSha(candidateSha, "candidate_sha");
  const correlation = requireCorrelationId(correlationId);
  const cacheMode = requireChoice(mode, ["warm", "cold"], "mode");
  const promotion = requireBoolean(promotionEnabled, "promotion_enabled");
  if (cacheMode === "cold" && promotion) fail("Mode cold tidak boleh dipromosikan");
  const job = requirePositiveInteger(jobId, "job_id");
  const runner = requirePositiveInteger(runnerId, "runner_id");
  if (runnerRegistrationRemoved !== true) {
    fail("Penghapusan registrasi runner JIT belum terbukti");
  }
  const cleanup = verifyCleanupEvidence({
    envelope: cleanupEnvelope,
    secret,
    expected: {
      repository: repo,
      repositoryId: repoId,
      runId: run,
      runAttempt: attempt,
      candidateSha: candidate,
      expectedMainSha: mainSha,
      correlationId: correlation,
      mode: cacheMode,
      promotionEnabled: promotion,
      jobId: job,
      runnerId: runner,
    },
  });
  let normalizedBuilds: BuildResult[];
  let stagingDigest: string | undefined;
  if (stagingEvidence !== undefined) {
    const staging = isRecord(stagingEvidence)
      ? stagingEvidence
      : fail("Bukti staging finalizer tidak valid");
    const build = staging["build"];
    if (build && isRecord(build)) {
      const actual = build["actual"];
      normalizedBuilds = normalizeBuildResults(actual);
    } else if (buildResults !== undefined) {
      normalizedBuilds = normalizeBuildResults(buildResults);
    } else {
      fail("Hasil build finalizer wajib tersedia");
    }
    if (staging["candidateSha"] !== candidate) {
      fail("Bukti staging finalizer tidak cocok dengan kandidat");
    }
    stagingDigest = evidenceDigest(staging);
  } else {
    normalizedBuilds = normalizeBuildResults(buildResults);
  }
  const inventorySource = inventory ?? cleanup.inventoryManifest ?? undefined;
  const inventoryManifest = normalizeInventoryInput(inventorySource);
  const result: FinalizerEvidence = {
    kind: "finalizer-evidence",
    version: 2,
    repository: repo,
    repositoryId: repoId,
    runId: run,
    runAttempt: attempt,
    runKey: `${String(run)}-${String(attempt)}`,
    expectedMainSha: mainSha,
    candidateSha: candidate,
    correlationId: correlation,
    mode: cacheMode,
    promotionEnabled: promotion,
    jobId: job,
    runnerId: runner,
    runnerRegistrationRemoved: true,
    cleanupEvidenceDigest: evidenceDigest(cleanupEnvelope),
    cleanup: {
      format: cleanup.format,
      cleanupAttempt: cleanup.cleanupAttempt ?? 1,
      cleanedAt: cleanup.completedAt,
      ok: true,
      residue: [],
      protectedIntact: true,
      inventoryDigest: cleanup.inventoryDigest,
      removedCount: cleanup.removedCount ?? cleanup.createdCount,
    },
    inventoryManifest,
    buildResults: normalizedBuilds,
    buildResultsDigest: evidenceDigest(normalizedBuilds),
    stagingEvidenceDigest: stagingDigest ?? null,
    finalizedAt: requireString(finalizedAt, "finalizedAt"),
    verified: true,
  };
  if (!Number.isFinite(Date.parse(result.finalizedAt))) {
    fail("Waktu bukti finalizer tidak valid");
  }
  return result;
}

export function verifyFinalizerEvidence({
  evidence: evidenceInput,
  expected: expectedInput,
  cleanupEnvelope,
  secret,
  stageEvidence,
}: VerifyFinalizerEvidenceOptions): VerifiedFinalizerEvidence {
  const evidence = isRecord(evidenceInput) ? evidenceInput : fail("Bukti finalizer tidak valid");
  const expected = isRecord(expectedInput)
    ? expectedInput
    : fail("Ekspektasi finalizer tidak valid");
  if (evidence["kind"] !== "finalizer-evidence") fail("Jenis bukti bukan finalizer-evidence");
  if (evidence["version"] !== 2) fail("Versi bukti finalizer tidak didukung");
  const repository = requireRepository(evidence["repository"], "finalizer.repository");
  if (
    repository !==
    requireRepository(expected["repository"] ?? "gemastik2026/gemastik", "expected.repository")
  ) {
    fail("repository bukti finalizer tidak cocok");
  }
  const repositoryId = requirePositiveInteger(evidence["repositoryId"], "finalizer.repositoryId");
  if (
    repositoryId !==
    requirePositiveInteger(
      expected["repositoryId"] ?? evidence["repositoryId"],
      "expected.repositoryId",
    )
  ) {
    fail("repositoryId bukti finalizer tidak cocok");
  }
  const runId = requirePositiveInteger(evidence["runId"], "finalizer.runId");
  if (runId !== requirePositiveInteger(expected["runId"], "expected.runId")) {
    fail("runId bukti finalizer tidak cocok");
  }
  const runAttempt = requirePositiveInteger(evidence["runAttempt"], "finalizer.runAttempt");
  if (runAttempt !== requirePositiveInteger(expected["runAttempt"], "expected.runAttempt")) {
    fail("runAttempt bukti finalizer tidak cocok");
  }
  const runKeyRaw = evidence["runKey"];
  if (runKeyRaw !== `${String(runId)}-${String(runAttempt)}`) {
    fail("runKey bukti finalizer tidak konsisten");
  }
  const runKey = requireString(runKeyRaw, "finalizer.runKey");
  const expectedMainSha = requireSha(evidence["expectedMainSha"], "finalizer.expectedMainSha");
  if (expectedMainSha !== requireSha(expected["expectedMainSha"], "expected.expectedMainSha")) {
    fail("expectedMainSha bukti finalizer tidak cocok");
  }
  const candidateSha = requireSha(evidence["candidateSha"], "finalizer.candidateSha");
  if (candidateSha !== requireSha(expected["candidateSha"], "expected.candidateSha")) {
    fail("candidateSha bukti finalizer tidak cocok");
  }
  const correlationId = requireCorrelationId(evidence["correlationId"]);
  if (correlationId !== requireCorrelationId(expected["correlationId"] ?? correlationId)) {
    fail("correlationId bukti finalizer tidak cocok");
  }
  const mode = requireChoice(evidence["mode"], ["warm", "cold"], "finalizer.mode");
  if (
    expected["mode"] !== undefined &&
    mode !== requireChoice(expected["mode"], ["warm", "cold"], "expected.mode")
  ) {
    fail("mode bukti finalizer tidak cocok");
  }
  const promotionEnabled = requireBoolean(
    evidence["promotionEnabled"],
    "finalizer.promotionEnabled",
  );
  if (
    expected["promotionEnabled"] !== undefined &&
    promotionEnabled !== requireBoolean(expected["promotionEnabled"], "expected.promotionEnabled")
  ) {
    fail("promotionEnabled bukti finalizer tidak cocok");
  }
  const jobId = requireStrictPositiveInteger(evidence["jobId"], "finalizer.jobId");
  if (
    expected["jobId"] !== undefined &&
    jobId !== requirePositiveInteger(expected["jobId"], "expected.jobId")
  ) {
    fail("jobId bukti finalizer tidak cocok");
  }
  const runnerId = requireStrictPositiveInteger(evidence["runnerId"], "finalizer.runnerId");
  if (
    expected["runnerId"] !== undefined &&
    runnerId !== requirePositiveInteger(expected["runnerId"], "expected.runnerId")
  ) {
    fail("runnerId bukti finalizer tidak cocok");
  }
  if (evidence["runnerRegistrationRemoved"] !== true) {
    fail("Penghapusan registrasi runner JIT tidak terbukti pada bukti finalizer");
  }
  const cleanupEvidenceDigest = requireHexDigest(
    evidence["cleanupEvidenceDigest"] ?? evidence["cleanupDigest"],
    "finalizer.cleanupEvidenceDigest",
  );
  const cleanupRaw = evidence["cleanup"];
  const cleanup = isRecord(cleanupRaw)
    ? cleanupRaw
    : fail("Ringkasan cleanup finalizer tidak valid");
  if (cleanup["ok"] !== true) fail("Bukti finalizer menandai cleanup gagal");
  if (requireArray(cleanup["residue"] ?? [], "finalizer.cleanup.residue").length > 0) {
    fail("Bukti finalizer masih memuat residu");
  }
  if (cleanup["protectedIntact"] !== true) fail("Resource terproteksi tidak utuh pada finalizer");
  const cleanupAttempt = requirePositiveInteger(
    cleanup["cleanupAttempt"] ?? 1,
    "finalizer.cleanup.cleanupAttempt",
  );
  const cleanedAt = requireString(cleanup["cleanedAt"], "finalizer.cleanup.cleanedAt");
  if (!Number.isFinite(Date.parse(cleanedAt))) fail("Waktu cleanup finalizer tidak valid");
  const inventoryManifest = verifyInventoryManifest(evidence["inventoryManifest"]);
  if (expected["inventoryDigest"] !== undefined) {
    if (
      requireHexDigest(expected["inventoryDigest"], "expected.inventoryDigest") !==
      inventoryManifest.digest
    ) {
      fail("Digest manifest inventaris finalizer tidak cocok");
    }
  }
  const rawBuildResults = evidence["buildResults"];
  const buildResults = isUnknownArray(rawBuildResults)
    ? normalizeBuildResults(rawBuildResults)
    : [];
  if (buildResults.length === 0) fail("Hasil build bukti finalizer tidak tersedia");
  const buildDigest = requireHexDigest(
    evidence["buildResultsDigest"],
    "finalizer.buildResultsDigest",
  );
  if (buildDigest !== evidenceDigest(buildResults)) {
    fail("Digest hasil build finalizer tidak cocok");
  }
  const stagingDigestRaw = evidence["stagingEvidenceDigest"];
  const stagingDigest =
    stagingDigestRaw === undefined || stagingDigestRaw === null
      ? null
      : requireHexDigest(stagingDigestRaw, "finalizer.stagingEvidenceDigest");
  if (stageEvidence !== undefined) {
    if (!isRecord(stageEvidence)) fail("Bukti staging tidak valid");
    if (stagingDigest === null || stagingDigest !== evidenceDigest(stageEvidence)) {
      fail("Digest bukti staging tidak cocok dengan bukti finalizer");
    }
  }
  if (cleanupEnvelope !== undefined) {
    if (evidenceDigest(cleanupEnvelope) !== cleanupEvidenceDigest) {
      fail("Digest bukti cleanup tidak cocok dengan bukti finalizer");
    }
    if (typeof secret !== "undefined") {
      verifyCleanupEvidence({
        envelope: cleanupEnvelope,
        secret,
        expected: {
          repository,
          repositoryId,
          runId,
          runAttempt,
          candidateSha,
          expectedMainSha,
          correlationId,
          mode,
          promotionEnabled: true,
          jobId,
          runnerId,
        },
      });
    } else {
      const rawCleanup = isRecord(cleanupEnvelope)
        ? cleanupEnvelope
        : fail("Bukti cleanup tidak valid");
      if (rawCleanup["schemaVersion"] === 1 || rawCleanup["schemaVersion"] === 2) {
        if (rawCleanup["runId"] !== undefined && Number(rawCleanup["runId"]) !== runId) {
          fail("runId bukti cleanup tidak cocok");
        }
        if (
          rawCleanup["runAttempt"] !== undefined &&
          Number(rawCleanup["runAttempt"]) !== runAttempt
        ) {
          fail("runAttempt bukti cleanup tidak cocok");
        }
        if (
          rawCleanup["runKey"] !== undefined &&
          rawCleanup["runKey"] !== `${String(runId)}-${String(runAttempt)}`
        ) {
          fail("runKey bukti cleanup tidak cocok");
        }
        if (rawCleanup["sha"] !== undefined && rawCleanup["sha"] !== candidateSha) {
          fail("sha bukti cleanup tidak cocok");
        }
        if (rawCleanup["ok"] !== true) fail("Bukti cleanup menandai kegagalan");
        const rawResidue = rawCleanup["residue"];
        if (!isUnknownArray(rawResidue) || rawResidue.length > 0) {
          fail("Bukti cleanup masih memuat residu");
        }
        if (rawCleanup["protectedIntact"] !== true) fail("Resource terproteksi tidak utuh");
      }
    }
  }
  return {
    kind: "finalizer-evidence",
    version: 2,
    repository,
    repositoryId,
    runId,
    runAttempt,
    runKey,
    expectedMainSha,
    candidateSha,
    correlationId,
    mode,
    promotionEnabled,
    jobId,
    runnerId,
    runnerRegistrationRemoved: true,
    cleanupEvidenceDigest,
    cleanupAttempt,
    cleanedAt,
    inventoryManifest,
    buildResults,
    verified: true,
  };
}
