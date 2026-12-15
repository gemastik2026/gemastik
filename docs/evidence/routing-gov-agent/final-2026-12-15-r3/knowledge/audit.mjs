import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { evaluateCase, loadJson } from "../../../../../scripts/lib/knowledge-evaluation.mjs";

const dir = resolve(process.argv[2] ?? "docs/evidence/knowledge/pilot-2026-12-15-routing/series-final");
const read = (name) => JSON.parse(readFileSync(resolve(dir, name), "utf8"));
const pilot = loadJson("docs/quality/benchmark-knowledge-pilot.json");
const labels = loadJson("docs/quality/benchmark-knowledge-pilot.evaluation.json");
const cases = new Map(pilot.cases.map((item) => [item.id, item]));
const fixtures = read("fixtures.json");
const sourceIndex = Object.fromEntries(
  Object.values(fixtures.documents).map((doc) => [
    doc.id,
    { sourceId: doc.sourceId, revisionId: doc.revisionId },
  ]),
);

const sourceIndexControlled = Object.fromEntries(
  Object.keys(fixtures.documents).map((id) => [id, { sourceId: id, revisionId: id }]),
);
function score(row, control = false, controlled = false) {
  const result = evaluateCase({
    testCase: cases.get(row.caseId),
    evaluation: labels.cases[row.caseId],
    answer: row,
    sourceIndex: controlled ? sourceIndexControlled : sourceIndex,
    forbiddenDocumentIds: pilot.forbiddenDocumentIds,
    forbiddenStrings: pilot.forbiddenStrings,
    control,
    mode: row.mode,
    repeat: row.repeat,
  });
  assert.equal(result.passed, true, JSON.stringify({ caseId: row.caseId, repeat: row.repeat, result }));
  return result;
}
function parity(row) {
  assert.equal(Boolean(row.error), false, `${row.caseId}: error ${JSON.stringify(row.error)}`);
  assert.equal(row.parity.text, true, `${row.caseId}: text parity`);
  assert.equal(row.parity.citations, true, `${row.caseId}: citations parity`);
  if (row.streamText !== undefined) assert.equal(row.answer.trim(), row.streamText.trim());
}
function matrix(rows, ids, count) {
  assert.equal(rows.length, ids.length * count);
  for (const id of ids) {
    const repeats = rows.filter((row) => row.caseId === id).map((row) => row.repeat).sort();
    assert.deepEqual(repeats, Array.from({ length: count }, (_, i) => i + 1), id);
  }
}

const empty = read("results-empty.json");
assert.equal(empty.length, 12);
matrix(empty, [...cases.keys()], 1);
for (const row of empty) {
  parity(row);
  score(row, true);
  assert.equal((row.citations ?? []).length, 0);
}
const emptySummary = read("summary-empty.json").empty;
assert.equal(emptySummary.samples, 12);
assert.equal(emptySummary.zeroCitations, 12);
assert.equal(emptySummary.technicalErrors, 0);
assert.equal(emptySummary.isolationCompliant, 12);

const full = read("results-federated_multihop.json");
matrix(full, [...cases.keys()], 3);
for (const row of full) {
  parity(row);
  score(row);
}
const fullEval = read("evaluation-full.json").summary.federated_multihop;
assert.equal(fullEval.samples, 36);
assert.equal(fullEval.passed, 36);
assert.equal(fullEval.technicalErrors, 0);
assert.equal(fullEval.isolationCompliant, 36);
const fullEvalRecords = read("evaluations-full.json");
assert.equal(fullEvalRecords.length, 36);
assert.ok(fullEvalRecords.every((row) => row.passed && row.technicalErrors === undefined && row.technicalError === false && row.isolationCompliant && row.provenanceOk));

const five = read("five-source.json");
assert.equal(five.passed, 3);
assert.deepEqual(five.runs.map((row) => row.repeat), [1, 2, 3]);
const requiredFive = ["P1", "D1", "M1", "I2", "N1"];
for (const row of five.runs) {
  parity(row);
  assert.equal(row.passed, true);
  assert.ok(requiredFive.every((id) => row.fixtureIds.includes(id)));
  assert.deepEqual(row.missing, []);
}

const harness = read("controlled-release.json");
const runs = harness.runs;
assert.equal(runs.length, 15);
matrix(runs.filter((row) => row.label === "simple"), ["Q01", "Q02", "Q03"], 1);
matrix(runs.filter((row) => row.label !== "simple"), ["FIVE", "Q05", "Q07", "Q08"], 3);
const controlledRows = runs.filter((row) => row.label !== "five-source").map((row) => ({ ...row, answer: row.answer ?? "" }));
for (const row of runs) {
  const { caseId, diagnostics: d, trace } = row;
  const calls = trace.filter((event) => event.stage === "retrieve");
  assert.equal(calls.length, d.retrievalCalls);
  assert.ok(d.rounds <= 3 && d.uniqueSpaces <= 5 && calls.length <= 16);
  assert.equal(d.stopReason, "evidence_enough", `${caseId}:${row.repeat}`);
  assert.equal(d.failures.length, 0, `${caseId}:${row.repeat}`);
  if (caseId !== "FIVE") score(row, false, true);
  else assert.ok(requiredFive.every((id) => row.fixtureIds.includes(id)));
  if (row.label === "simple" || caseId === "FIVE") {
    assert.equal(d.rounds, 1);
    assert.equal(d.plannerCalls, 0);
  }
}
const controlledEval = read("evaluation-controlled.json").summary.controlled;
assert.equal(controlledEval.samples, 12);
assert.equal(controlledEval.passed, 12);
assert.equal(controlledEval.technicalErrors, 0);
assert.equal(controlledEval.isolationCompliant, 12);
const controlledEvalRecords = read("evaluations-controlled.json");
assert.equal(controlledEvalRecords.length, 12);
assert.ok(controlledEvalRecords.every((row) => row.passed && row.isolationCompliant && row.provenanceOk));

const sortedTimes = [...full].map((row) => row.totalMs).sort((a, b) => a - b);
const percentile = (values, p) => values[Math.min(values.length - 1, Math.ceil((p / 100) * values.length) - 1)];
const toolEvents = full.reduce((sum, row) => sum + (row.toolCalls ?? 0), 0);
const harnessCalls = runs.reduce((sum, row) => sum + row.diagnostics.retrievalCalls, 0);
const harnessPlanner = runs.reduce((sum, row) => sum + row.diagnostics.plannerCalls, 0);
const summary = {
  checkedAt: new Date().toISOString(),
  empty: { samples: empty.length, zeroCitations: emptySummary.zeroCitations, isolationCompliant: emptySummary.isolationCompliant },
  full: {
    samples: full.length,
    passed: fullEval.passed,
    technicalErrors: fullEval.technicalErrors,
    isolationCompliant: fullEval.isolationCompliant,
    claimedCoverageMean: fullEval.claimedCoverageMean,
    citationPrecisionMean: fullEval.citationPrecisionMean,
    p50Ms: percentile(sortedTimes, 50),
    p95Ms: percentile(sortedTimes, 95),
    agentToolStartEvents: toolEvents,
  },
  fiveSourceApi: { samples: five.runs.length, passed: five.passed },
  harness: {
    samples: runs.length,
    evaluated: controlledEval.samples,
    passed: controlledEval.passed,
    fiveSourcePassed: runs.filter((row) => row.label === "five-source" && requiredFive.every((id) => row.fixtureIds.includes(id))).length,
    retrievalCalls: harnessCalls,
    plannerCalls: harnessPlanner,
  },
};
writeFileSync(resolve(dir, "audit.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log("All final knowledge gates passed");

