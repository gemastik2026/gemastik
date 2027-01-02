#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { resolveEvidencePath } from "./lib/evidence.ts";
import {
  evaluateCase,
  summarizeEvaluations,
  loadJson,
  type EvaluationDefinition,
  type SourceRecord,
} from "./lib/knowledge-evaluation.ts";

const args = new Map<string, string | undefined>();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  if (key === undefined) throw new Error("Unexpected argument undefined");
  if (!key.startsWith("--")) throw new Error(`Unexpected argument ${key}`);
  args.set(key.slice(2), process.argv[index + 1]);
}

const PILOT = resolve(
  args.get("pilot") ?? "scripts/fixtures/knowledge/benchmark-knowledge-pilot.json",
);
const LABELS = resolve(
  args.get("labels") ?? "scripts/fixtures/knowledge/benchmark-knowledge-pilot.evaluation.json",
);
const FIXTURES = resolve(args.get("fixtures") ?? "scripts/fixtures/knowledge/pilot-fixtures.json");
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const outArg = args.get("out");
if (!outArg) throw new Error("--out <path di dalam evidence/> wajib diberikan");
const OUT_DIR = resolveEvidencePath(ROOT, outArg, "--out");
const FORCE = args.get("force") === "true";

const evaluationSchema = z
  .object({
    expected: z.string(),
    claims: z
      .array(
        z.object({
          source: z.string(),
          required: z.array(z.array(z.string())),
        }),
      )
      .optional(),
    forbiddenPatterns: z.array(z.string()).optional(),
    limitationWords: z.array(z.string()).optional(),
  })
  .loose();
const pilotSchema = z
  .object({
    cases: z.array(z.object({ id: z.string() }).loose()),
    forbiddenDocumentIds: z.array(z.string()),
    forbiddenStrings: z.array(z.string()),
  })
  .loose();
const labelsSchema = z
  .object({
    version: z.unknown(),
    cases: z.record(z.string(), evaluationSchema),
  })
  .loose();
const fixturesSchema = z
  .object({
    documents: z.record(
      z.string(),
      z
        .object({
          id: z.string(),
          sourceId: z.string().nullable().optional(),
          revisionId: z.string().nullable().optional(),
        })
        .loose(),
    ),
  })
  .loose();
const citationSchema = z
  .object({
    referenceId: z.union([z.string(), z.number()]),
    sourceId: z.string(),
    location: z
      .object({
        revisionId: z.string().nullable().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();
const recordSchema = z
  .object({
    caseId: z.string(),
    mode: z.string().optional(),
    repeat: z.number().optional(),
    passed: z.boolean().nullable().optional(),
    sources: z.array(z.unknown()).optional(),
    citedGroups: z.array(z.unknown()).optional(),
    answer: z.string().nullable().optional(),
    storedText: z.string().nullable().optional(),
    streamText: z.string().nullable().optional(),
    citations: z.array(citationSchema).optional(),
    error: z.unknown().optional(),
  })
  .loose();

type EvaluationRecord = z.infer<typeof recordSchema>;

const pilot = pilotSchema.parse(loadJson(PILOT));
const labels = labelsSchema.parse(loadJson(LABELS)).cases;
const fixtures = fixturesSchema.parse(loadJson(FIXTURES));
const sourceIndex: Record<string, SourceRecord> = {};
for (const document of Object.values(fixtures.documents)) {
  if (document.sourceId) {
    sourceIndex[document.id] = {
      sourceId: document.sourceId,
      revisionId: document.revisionId,
    };
  }
}

const caseById = new Map(pilot.cases.map((testCase) => [testCase.id, testCase]));

function readResults(path: string): EvaluationRecord[] {
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error(`Expected JSON array in ${path}`);
    return recordSchema.array().parse(parsed);
  }
  const lines: unknown[] = text
    .split("\n")
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line));
  return recordSchema.array().parse(lines);
}

function evaluateSeries(
  name: string,
  path: string,
  filter: ((record: EvaluationRecord) => boolean) | null = null,
  options: { control?: boolean | undefined } = {},
) {
  const records = readResults(path).filter(filter ?? (() => true));
  const evaluations = records.map((record) => {
    const testCase = caseById.get(record.caseId);
    const evaluation: EvaluationDefinition | undefined = labels[record.caseId];
    if (!testCase || !evaluation) {
      throw new Error(`Missing case or label for ${record.caseId}`);
    }
    const result = evaluateCase({
      testCase,
      evaluation,
      answer: record,
      sourceIndex,
      forbiddenDocumentIds: pilot.forbiddenDocumentIds,
      forbiddenStrings: pilot.forbiddenStrings,
      mode: record.mode ?? name,
      repeat: record.repeat ?? 1,
      control: options.control === true,
    });
    return {
      ...result,
      oldPassed: record.passed ?? null,
      oldSources: record.sources ?? [],
      oldCitedGroups: record.citedGroups ?? [],
    };
  });
  const summary = summarizeEvaluations(evaluations);
  return { name, source: path, records: evaluations, summary };
}

function writeSeries(series: ReturnType<typeof evaluateSeries>) {
  mkdirSync(OUT_DIR, { recursive: true });
  const summaryPath = resolve(OUT_DIR, `evaluation-${series.name}.json`);
  const recordsPath = resolve(OUT_DIR, `evaluations-${series.name}.json`);
  if (!FORCE && (existsSync(summaryPath) || existsSync(recordsPath))) {
    throw new Error(`Refusing to overwrite ${summaryPath}; pass --force true`);
  }
  const labelsDocument = labelsSchema.parse(loadJson(LABELS));
  writeFileSync(
    summaryPath,
    JSON.stringify(
      {
        evaluator: labelsDocument.version,
        generatedAt: new Date().toISOString(),
        source: relative(process.cwd(), series.source).replace(/\\/g, "/"),
        summary: series.summary,
        changed: series.records.filter((item) => item.oldPassed !== item.passed).length,
        humanReview: series.records.filter((item) => item.requiresHumanReview).length,
      },
      null,
      2,
    ),
  );
  writeFileSync(recordsPath, JSON.stringify(series.records, null, 2));
  console.log(
    `${series.name}: samples=${String(series.records.length)} passed=${String(series.records.filter((item) => item.passed).length)} changed=${String(series.records.filter((item) => item.oldPassed !== item.passed).length)}`,
  );
  return { summaryPath, recordsPath };
}

const runDirArg = args.get("run-dir");
if (!runDirArg) throw new Error("--run-dir <path di dalam evidence/> wajib diberikan");
const baseDir = resolveEvidencePath(ROOT, runDirArg, "--run-dir");

const requested = args.get("series");
const all = args.get("all") === "true";
const outputs: Array<ReturnType<typeof writeSeries>> = [];

if (all) {
  outputs.push(
    writeSeries(evaluateSeries("full-history", resolve(baseDir, "results-rotated.json"))),
  );
  outputs.push(
    writeSeries(
      evaluateSeries("controlled-reference", resolve(baseDir, "results-federated-controlled.json")),
    ),
  );
  outputs.push(
    writeSeries(
      evaluateSeries(
        "controlled-multihop-reference",
        resolve(baseDir, "results-multihop-controlled.json"),
      ),
    ),
  );
  outputs.push(
    writeSeries(
      evaluateSeries("empty-control", resolve(baseDir, "results-empty.json"), null, {
        control: true,
      }),
    ),
  );
} else if (requested) {
  const [file, name] = requested.split("=");
  if (file === undefined) throw new Error("Invalid --series value");
  outputs.push(writeSeries(evaluateSeries(name ?? "custom", resolve(baseDir, file))));
} else {
  throw new Error("Pass --all true or --series <file>=<name>");
}

console.log(JSON.stringify({ outputs }, null, 2));
