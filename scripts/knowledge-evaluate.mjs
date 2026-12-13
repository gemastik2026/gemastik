#!/usr/bin/env node
/**
 * Offline re-evaluation of archived knowledge-pilot results.
 *
 * No network access: every marker is resolved against the archived citations,
 * the recorded fixture map, and the evaluator labels. Refuses to overwrite an
 * existing evaluation unless --force is passed.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import {
  evaluateCase,
  summarizeEvaluations,
  loadJson,
} from "./lib/knowledge-evaluation.mjs";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index];
  if (!key.startsWith("--")) throw new Error(`Unexpected argument ${key}`);
  args.set(key.slice(2), process.argv[index + 1]);
}

const PILOT = resolve(args.get("pilot") ?? "docs/quality/benchmark-knowledge-pilot.json");
const LABELS = resolve(
  args.get("labels") ?? "docs/quality/benchmark-knowledge-pilot.evaluation.json",
);
const FIXTURES = resolve(
  args.get("fixtures") ?? "docs/evidence/knowledge/pilot-fixtures.json",
);
const OUT_DIR = resolve(
  args.get("out") ?? "docs/evidence/knowledge/pilot-2026-12-13/reevaluation",
);
const FORCE = args.get("force") === "true";

const pilot = loadJson(PILOT);
const labels = loadJson(LABELS).cases;
const fixtures = loadJson(FIXTURES);
const sourceIndex = Object.fromEntries(
  Object.values(fixtures.documents)
    .filter((document) => document.sourceId)
    .map((document) => [
      document.id,
      { sourceId: document.sourceId, revisionId: document.revisionId },
    ]),
);

const caseById = new Map(pilot.cases.map((testCase) => [testCase.id, testCase]));

function readResults(path) {
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  if (text.startsWith("[")) return JSON.parse(text);
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function evaluateSeries(name, path, filter, options = {}) {
  const records = readResults(path).filter(filter ?? (() => true));
  const evaluations = records.map((record) => {
    const testCase = caseById.get(record.caseId);
    const evaluation = labels[record.caseId];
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

function writeSeries(series) {
  mkdirSync(OUT_DIR, { recursive: true });
  const summaryPath = resolve(OUT_DIR, `evaluation-${series.name}.json`);
  const recordsPath = resolve(OUT_DIR, `evaluations-${series.name}.json`);
  if (!FORCE && (existsSync(summaryPath) || existsSync(recordsPath))) {
    throw new Error(`Refusing to overwrite ${summaryPath}; pass --force true`);
  }
  writeFileSync(
    summaryPath,
    JSON.stringify(
      {
        evaluator: loadJson(LABELS).version,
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
    `${series.name}: samples=${series.records.length} passed=${series.records.filter((item) => item.passed).length} changed=${series.records.filter((item) => item.oldPassed !== item.passed).length}`,
  );
  return { summaryPath, recordsPath };
}

const baseDir = resolve(
  args.get("run-dir") ?? "docs/evidence/knowledge/pilot-2026-12-13",
);

const requested = args.get("series");
const all = args.get("all") === "true";
const outputs = [];

if (all) {
  outputs.push(
    writeSeries(
      evaluateSeries("full-history", resolve(baseDir, "results-rotated.json")),
    ),
  );
  outputs.push(
    writeSeries(
      evaluateSeries(
        "controlled-reference",
        resolve(baseDir, "results-federated-controlled.json"),
      ),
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
  outputs.push(
    writeSeries(evaluateSeries(name ?? "custom", resolve(baseDir, file))),
  );
} else {
  throw new Error("Pass --all true or --series <file>=<name>");
}

console.log(JSON.stringify({ outputs }, null, 2));
