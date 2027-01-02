#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { resolveEvidencePath, sanitizeEvidence } from "./lib/evidence.ts";

const args = new Map<string, string | undefined>();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  if (key === undefined) throw new Error("Unexpected argument undefined");
  if (!key.startsWith("--")) throw new Error(`Unexpected argument ${key}`);
  args.set(key.slice(2), process.argv[index + 1]);
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const runDirArg = args.get("run-dir");
if (!runDirArg) throw new Error("--run-dir <path di dalam evidence/> wajib diberikan");
const BASE = resolveEvidencePath(ROOT, runDirArg, "--run-dir");
const outArg = args.get("out");
const OUT = outArg === undefined ? null : resolveEvidencePath(ROOT, outArg, "--out");
const BUILD = args.get("build") === "true";
if (BUILD && OUT === null) {
  throw new Error("--build true membutuhkan --out <path di dalam evidence/>");
}
const MODES = ["legacy", "federated", "federated_multihop"];
const FORCE = args.get("force") === "true";

function parseJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

const readJson = (path: string): unknown => parseJson(readFileSync(path, "utf8"));
const readNdjson = (path: string): unknown[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => parseJson(line));

const legacyRecordSchema = z
  .object({
    runId: z.string(),
    conversationId: z.string().optional(),
    mode: z.string(),
    citedClaimCoverage: z.number().nullable(),
    docCoverage: z.number().nullable(),
    citationPrecision: z.number().nullable(),
    passed: z.boolean(),
    partial: z.boolean(),
    expected: z.string(),
    sources: z.array(z.unknown()),
    isolationViolation: z.boolean(),
    parity: z
      .object({
        text: z.boolean().optional(),
        citations: z.boolean().optional(),
      })
      .loose()
      .nullable()
      .optional(),
    error: z.unknown().optional(),
    firstTokenMs: z.number().nullable(),
    totalMs: z.number(),
  })
  .loose();
const legacyRecordArraySchema = z.array(legacyRecordSchema);
const identityRecordSchema = legacyRecordSchema.extend({
  runId: z.string(),
  conversationId: z.string(),
});
const identityRecordArraySchema = z.array(identityRecordSchema);

type LegacyRecord = z.infer<typeof legacyRecordSchema>;

interface LegacySummary {
  samples: number;
  passed: number;
  passRate: number;
  partial: number;
  abstained: number;
  docCoverageMean: number | null;
  citedClaimCoverageMean: number | null;
  citationPrecisionMean: number | null;
  isolationViolations: number;
  parityFailures: number;
  errors: number;
  timeToFirstTextP50Ms: number | null;
  timeToFirstTextP95Ms: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index] ?? null;
}

function summarizeLegacy(results: readonly LegacyRecord[]): Record<string, LegacySummary> {
  const groups: Record<string, LegacyRecord[]> = {};
  for (const result of results) {
    (groups[result.mode] ??= []).push(result);
  }
  const summary: Record<string, LegacySummary> = {};
  for (const [mode, list] of Object.entries(groups)) {
    const withClaims = list.filter(
      (item): item is LegacyRecord & { citedClaimCoverage: number } =>
        item.citedClaimCoverage !== null,
    );
    const withDocs = list.filter(
      (item): item is LegacyRecord & { docCoverage: number } => item.docCoverage !== null,
    );
    const withPrecision = list.filter(
      (item): item is LegacyRecord & { citationPrecision: number } =>
        item.citationPrecision !== null,
    );
    summary[mode] = {
      samples: list.length,
      passed: list.filter((item) => item.passed).length,
      passRate: list.filter((item) => item.passed).length / list.length,
      partial: list.filter((item) => item.partial).length,
      abstained: list.filter((item) => item.expected === "abstain" && item.sources.length === 0)
        .length,
      docCoverageMean:
        withDocs.length === 0
          ? null
          : withDocs.reduce((sum, item) => sum + item.docCoverage, 0) / withDocs.length,
      citedClaimCoverageMean:
        withClaims.length === 0
          ? null
          : withClaims.reduce((sum, item) => sum + item.citedClaimCoverage, 0) / withClaims.length,
      citationPrecisionMean:
        withPrecision.length === 0
          ? null
          : withPrecision.reduce((sum, item) => sum + item.citationPrecision, 0) /
            withPrecision.length,
      isolationViolations: list.filter((item) => item.isolationViolation).length,
      parityFailures: list.filter((item) => !item.parity?.text || !item.parity.citations).length,
      errors: list.filter((item) => item.error).length,
      timeToFirstTextP50Ms: percentile(
        list.map((item) => item.firstTokenMs).filter((value): value is number => value !== null),
        50,
      ),
      timeToFirstTextP95Ms: percentile(
        list.map((item) => item.firstTokenMs).filter((value): value is number => value !== null),
        95,
      ),
      latencyP50Ms: percentile(
        list.map((item) => item.totalMs),
        50,
      ),
      latencyP95Ms: percentile(
        list.map((item) => item.totalMs),
        95,
      ),
    };
  }
  return summary;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function deepEqual(left: unknown, right: unknown, path = ""): string[] {
  if (left === right) return [];
  if (typeof left !== typeof right || !isRecord(left) || !isRecord(right)) {
    return [`${path}: ${JSON.stringify(left)} != ${JSON.stringify(right)}`];
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return [`${path}: array/object mismatch`];
  }
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const errors: string[] = [];
  for (const key of keys) {
    errors.push(...deepEqual(left[key], right[key], `${path}.${key}`));
  }
  return errors;
}

function byRunId(records: readonly LegacyRecord[]): LegacyRecord[] {
  return [...records].sort((left, right) => left.runId.localeCompare(right.runId));
}

const canonical = legacyRecordArraySchema.parse(readJson(resolve(BASE, "results-rotated.json")));
const expectedCounts = { total: 108, perMode: 36 };
const problems: string[] = [];

if (canonical.length !== expectedCounts.total) {
  problems.push(`canonical count ${String(canonical.length)} != ${String(expectedCounts.total)}`);
}
for (const mode of MODES) {
  const modeRecords = canonical.filter((item) => item.mode === mode);
  if (modeRecords.length !== expectedCounts.perMode) {
    problems.push(
      `${mode}: ${String(modeRecords.length)} records != ${String(expectedCounts.perMode)}`,
    );
  }
  const archivedJson = legacyRecordArraySchema.parse(
    readJson(resolve(BASE, `results-${mode}.json`)),
  );
  const archivedNdjson = legacyRecordArraySchema.parse(
    readNdjson(resolve(BASE, `cases-${mode}.ndjson`)),
  );
  const archivedVariants: Array<[string, LegacyRecord[]]> = [
    ["json", archivedJson],
    ["ndjson", archivedNdjson],
  ];
  for (const [label, archived] of archivedVariants) {
    if (archived.length !== expectedCounts.perMode) {
      problems.push(`${mode}/${label}: ${String(archived.length)} records`);
    }
    const differences = deepEqual(byRunId(modeRecords), byRunId(archived), `${mode}.${label}`);
    problems.push(...differences);
  }
}

const rebuiltSummary = summarizeLegacy(canonical);
const archivedRotatedSummary = readJson(resolve(BASE, "summary-rotated.json"));
problems.push(...deepEqual(rebuiltSummary, archivedRotatedSummary, "summary-rotated"));
for (const mode of MODES) {
  const modeSummary = summarizeLegacy(canonical.filter((item) => item.mode === mode));
  const archived = readJson(resolve(BASE, `summary-${mode}.json`));
  problems.push(...deepEqual(modeSummary, archived, `summary-${mode}`));
}

interface ControlledIdentity {
  mode: string;
  json: { file: string; count: number; runIds: string[] };
  ndjson: { file: string; count: number; runIds: string[] };
  runIdCollisions: number;
  conversationOverlap: number;
  separateIdentities: boolean;
}

function controlledIdentity(): ControlledIdentity[] {
  const identities: ControlledIdentity[] = [];
  const configs: Array<[string, string, string]> = [
    [
      "results-federated-controlled.json",
      "cases-federated-controlled.ndjson",
      "federated-controlled",
    ],
    ["results-multihop-controlled.json", "cases-multihop-controlled.ndjson", "multihop-controlled"],
  ];
  for (const [jsonName, ndjsonName, modes] of configs) {
    const json = identityRecordArraySchema.parse(readJson(resolve(BASE, jsonName)));
    const ndjson = identityRecordArraySchema.parse(readNdjson(resolve(BASE, ndjsonName)));
    const jsonIds = new Set(json.map((item) => item.runId));
    const ndjsonIds = new Set(ndjson.map((item) => item.runId));
    const collisions = [...jsonIds].filter((id) => ndjsonIds.has(id));
    const jsonConversations = new Set(json.map((item) => item.conversationId));
    const ndjsonConversations = new Set(ndjson.map((item) => item.conversationId));
    const conversationOverlap = [...jsonConversations].filter((id) => ndjsonConversations.has(id));
    identities.push({
      mode: modes,
      json: { file: jsonName, count: json.length, runIds: [...jsonIds] },
      ndjson: { file: ndjsonName, count: ndjson.length, runIds: [...ndjsonIds] },
      runIdCollisions: collisions.length,
      conversationOverlap: conversationOverlap.length,
      separateIdentities: conversationOverlap.length === 0,
    });
    if (json.length !== 12) problems.push(`${jsonName}: ${String(json.length)} != 12`);
    if (ndjson.length !== 6) problems.push(`${ndjsonName}: ${String(ndjson.length)} != 6`);
    if (conversationOverlap.length > 0) {
      problems.push(`${modes}: JSON and NDJSON share conversationId`);
    }
  }
  return identities;
}

const controlled = controlledIdentity();

const independentFiles = [
  "five-source.json",
  "five-source-diagnostics.txt",
  "load-series.json",
  "load-series-metadata.json",
  "quality-run-metadata.json",
  "results-empty.json",
  "summary-empty.json",
  "test-ai-plane.txt",
  "test-integration.txt",
  "test-platform-api.txt",
];
for (const file of independentFiles) {
  if (!existsSync(resolve(BASE, file))) problems.push(`missing independent evidence ${file}`);
}

const secretPatterns: RegExp[] = [
  /postgres:\/\/[^\s"]+:[^"*\s]+@/i,
  /Bearer\s+[A-Za-z0-9._-]{12,}/,
  /(?:password|service[_-]?token|secret)[^\n]{0,20}[=:]\s*["']?[A-Za-z0-9+/=_-]{12,}/i,
];
for (const file of [
  resolve(args.get("fixtures") ?? "scripts/fixtures/knowledge/pilot-fixtures.json"),
  "results-rotated.json",
  "quality-run-metadata.json",
  "load-series-metadata.json",
]) {
  const text = readFileSync(resolve(BASE, file), "utf8");
  for (const pattern of secretPatterns) {
    if (pattern.test(text)) problems.push(`${file}: possible secret ${String(pattern)}`);
  }
}

if (BUILD && OUT !== null) {
  if (existsSync(OUT) && !FORCE) {
    throw new Error(`Refusing to overwrite ${OUT}; pass --force true`);
  }
  mkdirSync(OUT, { recursive: true });
  for (const mode of MODES) {
    const modeRecords = canonical.filter((item) => item.mode === mode);
    writeFileSync(resolve(OUT, `results-${mode}.json`), JSON.stringify(modeRecords, null, 2));
    writeFileSync(
      resolve(OUT, `cases-${mode}.ndjson`),
      `${modeRecords.map((item) => JSON.stringify(item)).join("\n")}\n`,
    );
    writeFileSync(
      resolve(OUT, `summary-${mode}.json`),
      JSON.stringify(summarizeLegacy(modeRecords), null, 2),
    );
  }
  writeFileSync(resolve(OUT, "results-rotated.json"), JSON.stringify(canonical, null, 2));
  writeFileSync(resolve(OUT, "summary-rotated.json"), JSON.stringify(rebuiltSummary, null, 2));
  writeFileSync(
    resolve(OUT, "series-identity.json"),
    JSON.stringify(
      { controlled, fullConversation: { count: canonical.length, modes: MODES } },
      null,
      2,
    ),
  );
}

const report = {
  verifiedAt: new Date().toISOString(),
  canonical: {
    file: "results-rotated.json",
    count: canonical.length,
    perMode: Object.fromEntries(
      MODES.map((mode) => [mode, canonical.filter((item) => item.mode === mode).length]),
    ),
  },
  controlled,
  independentFiles,
  problems,
  ok: problems.length === 0,
};
const reportText = sanitizeEvidence(JSON.stringify(report, null, 2));
if (typeof reportText !== "string") throw new Error("sanitized report must be text");
console.log(reportText);
if (problems.length > 0) process.exitCode = 1;
