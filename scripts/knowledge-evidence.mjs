#!/usr/bin/env node
/**
 * Verify and rebuild the knowledge-pilot evidence series.
 *
 * Canonical series:
 *   - full conversation: results-rotated.json (108 records, 36 per mode)
 *   - controlled reference: results-federated-controlled.json (12) and
 *     cases-federated-controlled.ndjson (6) are separate identities
 *   - controlled multi-hop: the same split
 *
 * `--verify` proves equality between the canonical copy and the derived
 * fragments. `--build --out <dir>` writes the derived fragments and legacy
 * summaries into a new directory; it never overwrites existing output.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  if (!key.startsWith("--")) throw new Error(`Unexpected argument ${key}`);
  args.set(key.slice(2), process.argv[index + 1]);
}

const BASE = resolve(
  args.get("run-dir") ?? "docs/evidence/knowledge/pilot-2026-12-13",
);
const OUT = resolve(args.get("out") ?? "docs/evidence/knowledge/pilot-2026-12-13/rebuilt");
const MODES = ["legacy", "federated", "federated_multihop"];
const FORCE = args.get("force") === "true";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const readNdjson = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

function summarizeLegacy(results) {
  const groups = {};
  for (const result of results) {
    (groups[result.mode] ??= []).push(result);
  }
  const summary = {};
  for (const [mode, list] of Object.entries(groups)) {
    const withClaims = list.filter((item) => item.citedClaimCoverage !== null);
    const withDocs = list.filter((item) => item.docCoverage !== null);
    const withPrecision = list.filter((item) => item.citationPrecision !== null);
    summary[mode] = {
      samples: list.length,
      passed: list.filter((item) => item.passed).length,
      passRate: list.filter((item) => item.passed).length / list.length,
      partial: list.filter((item) => item.partial).length,
      abstained: list.filter(
        (item) => item.expected === "abstain" && item.sources.length === 0,
      ).length,
      docCoverageMean:
        withDocs.length === 0
          ? null
          : withDocs.reduce((sum, item) => sum + item.docCoverage, 0) /
            withDocs.length,
      citedClaimCoverageMean:
        withClaims.length === 0
          ? null
          : withClaims.reduce((sum, item) => sum + item.citedClaimCoverage, 0) /
            withClaims.length,
      citationPrecisionMean:
        withPrecision.length === 0
          ? null
          : withPrecision.reduce((sum, item) => sum + item.citationPrecision, 0) /
            withPrecision.length,
      isolationViolations: list.filter((item) => item.isolationViolation).length,
      parityFailures: list.filter(
        (item) => !item.parity?.text || !item.parity?.citations,
      ).length,
      errors: list.filter((item) => item.error).length,
      timeToFirstTextP50Ms: percentile(
        list.map((item) => item.firstTokenMs).filter((value) => value !== null),
        50,
      ),
      timeToFirstTextP95Ms: percentile(
        list.map((item) => item.firstTokenMs).filter((value) => value !== null),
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

function deepEqual(left, right, path = "") {
  if (left === right) return [];
  if (typeof left !== typeof right || left === null || right === null) {
    return [`${path}: ${JSON.stringify(left)} != ${JSON.stringify(right)}`];
  }
  if (typeof left !== "object") {
    return [`${path}: ${JSON.stringify(left)} != ${JSON.stringify(right)}`];
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return [`${path}: array/object mismatch`];
  }
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const errors = [];
  for (const key of keys) {
    errors.push(...deepEqual(left[key], right[key], `${path}.${key}`));
  }
  return errors;
}

function byRunId(records) {
  return [...records].sort((left, right) => left.runId.localeCompare(right.runId));
}

const canonical = readJson(resolve(BASE, "results-rotated.json"));
const expectedCounts = { total: 108, perMode: 36 };
const problems = [];

if (canonical.length !== expectedCounts.total) {
  problems.push(`canonical count ${canonical.length} != ${expectedCounts.total}`);
}
for (const mode of MODES) {
  const modeRecords = canonical.filter((item) => item.mode === mode);
  if (modeRecords.length !== expectedCounts.perMode) {
    problems.push(`${mode}: ${modeRecords.length} records != ${expectedCounts.perMode}`);
  }
  const archivedJson = readJson(resolve(BASE, `results-${mode}.json`));
  const archivedNdjson = readNdjson(resolve(BASE, `cases-${mode}.ndjson`));
  for (const [label, archived] of [
    ["json", archivedJson],
    ["ndjson", archivedNdjson],
  ]) {
    if (archived.length !== expectedCounts.perMode) {
      problems.push(`${mode}/${label}: ${archived.length} records`);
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

function controlledIdentity() {
  const identities = [];
  for (const [jsonName, ndjsonName, modes] of [
    ["results-federated-controlled.json", "cases-federated-controlled.ndjson", "federated-controlled"],
    ["results-multihop-controlled.json", "cases-multihop-controlled.ndjson", "multihop-controlled"],
  ]) {
    const json = readJson(resolve(BASE, jsonName));
    const ndjson = readNdjson(resolve(BASE, ndjsonName));
    const jsonIds = new Set(json.map((item) => item.runId));
    const ndjsonIds = new Set(ndjson.map((item) => item.runId));
    const collisions = [...jsonIds].filter((id) => ndjsonIds.has(id));
    const jsonConversations = new Set(json.map((item) => item.conversationId));
    const ndjsonConversations = new Set(ndjson.map((item) => item.conversationId));
    const conversationOverlap = [...jsonConversations].filter((id) =>
      ndjsonConversations.has(id),
    );
    identities.push({
      mode: modes,
      json: { file: jsonName, count: json.length, runIds: [...jsonIds] },
      ndjson: { file: ndjsonName, count: ndjson.length, runIds: [...ndjsonIds] },
      runIdCollisions: collisions.length,
      conversationOverlap: conversationOverlap.length,
      separateIdentities: conversationOverlap.length === 0,
    });
    if (json.length !== 12) problems.push(`${jsonName}: ${json.length} != 12`);
    if (ndjson.length !== 6) problems.push(`${ndjsonName}: ${ndjson.length} != 6`);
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

const secretPatterns = [
  /postgres:\/\/[^\s"]+:[^"*\s]+@/i,
  /Bearer\s+[A-Za-z0-9._-]{12,}/,
  /(?:password|service[_-]?token|secret)[^\n]{0,20}[=:]\s*["']?[A-Za-z0-9+/=_-]{12,}/i,
];
for (const file of [
  "../pilot-fixtures.json",
  "results-rotated.json",
  "quality-run-metadata.json",
  "load-series-metadata.json",
]) {
  const text = readFileSync(resolve(BASE, file), "utf8");
  for (const pattern of secretPatterns) {
    if (pattern.test(text)) problems.push(`${file}: possible secret ${pattern}`);
  }
}

if (args.get("build") === "true") {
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
  writeFileSync(
    resolve(OUT, "summary-rotated.json"),
    JSON.stringify(rebuiltSummary, null, 2),
  );
  writeFileSync(
    resolve(OUT, "series-identity.json"),
    JSON.stringify({ controlled, fullConversation: { count: canonical.length, modes: MODES } }, null, 2),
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
writeFileSync(resolve(BASE, "series-identity.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (problems.length > 0) process.exitCode = 1;
