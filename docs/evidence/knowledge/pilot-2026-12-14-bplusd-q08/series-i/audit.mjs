import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluateCase, loadJson } from "../../../../../scripts/lib/knowledge-evaluation.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(name + ".json", import.meta.url)));
const pilot = loadJson("docs/quality/benchmark-knowledge-pilot.json");
const labels = loadJson("docs/quality/benchmark-knowledge-pilot.evaluation.json");
const sourceIndex = read("controlled-fixtures").documents;
const cases = new Map(pilot.cases.map((item) => [item.id, item]));
function score(row, control = false) {
  const result = evaluateCase({
    testCase: cases.get(row.caseId),
    evaluation: labels.cases[row.caseId],
    answer: row,
    sourceIndex,
    forbiddenDocumentIds: pilot.forbiddenDocumentIds,
    forbiddenStrings: pilot.forbiddenStrings,
    control,
    mode: row.mode,
    repeat: row.repeat,
  });
  assert.ok(result.passed, JSON.stringify(result));
}
function parity(row) {
  assert.ok(!row.error && row.parity.text && row.parity.citations);
  if (row.streamText !== undefined) assert.equal(row.answer.trim(), row.streamText.trim());
}
function matrix(rows, ids, count) {
  assert.equal(rows.length, ids.length * count);
  for (const id of ids) {
    const repeats = rows.filter((row) => row.caseId === id).map((row) => row.repeat).sort();
    assert.deepEqual(repeats, Array.from({ length: count }, (_, i) => i + 1), id);
  }
}
const empty = read("empty-results");
matrix(empty, [...cases.keys()], 1);
for (const row of empty) {
  parity(row);
  score(row, true);
  assert.equal(row.forbiddenHits.length, 0);
}
const smoke = read("smoke-results");
matrix(smoke, ["Q01", "Q08", "Q10"], 1);
for (const row of smoke) {
  parity(row);
  score(row);
}
const five = read("five-source").runs;
assert.deepEqual(five.map((row) => row.repeat), [1, 2, 3]);
const requiredFive = ["P1", "D1", "M1", "I2", "N1"];
for (const row of five) {
  parity(row);
  assert.ok(requiredFive.every((id) => row.fixtureIds.includes(id)));
}
const { runs } = read("controlled-release");
assert.equal(runs.length, 15);
matrix(runs.filter((row) => row.label === "simple"), ["Q01", "Q02", "Q03"], 1);
matrix(runs.filter((row) => row.label !== "simple"), ["Q05", "Q07", "Q08", "FIVE"], 3);
for (const row of runs) {
  const { caseId, diagnostics: d, trace } = row;
  const calls = trace.filter((event) => event.stage === "retrieve");
  assert.equal(calls.length, d.retrievalCalls);
  assert.ok(d.rounds <= 3 && d.uniqueSpaces <= 5 && calls.length <= 16);
  assert.equal(d.stopReason, "evidence_enough", caseId);
  assert.equal(d.failures.length, 0);
  if (caseId !== "FIVE") score(row);
  else assert.ok(requiredFive.every((id) => row.fixtureIds.includes(id)));
  if (row.label === "simple" || caseId === "FIVE") {
    assert.equal(d.rounds, 1);
    assert.equal(d.plannerCalls, 0);
  }
  if (row.label === "controlled") {
    const chain = labels.cases[caseId].claims.map((claim) => claim.source);
    assert.deepEqual(calls.map((call) => call.target), chain.map((id) => {
      const space = sourceIndex[id].space;
      return space === "platform" ? space : space + "-uji";
    }));
    for (const [i, id] of chain.entries()) {
      const evidence = calls[i].sources.find((s) => s.fixtureId === id)?.evidenceId;
      assert.ok(evidence);
      assert.equal(calls[i].round, i + 1);
      if (calls[i + 1]) assert.ok(calls[i + 1].triggerIds.includes(evidence));
      for (const stage of ["context", "cited"]) {
        assert.ok(trace.some((e) => e.stage === stage && e.sources.some((s) => s.fixtureId === id)));
      }
    }
  }
}
console.log("Empty, smoke, FIVE and controlled gates passed");
if (!process.argv.includes("--controlled-only")) {
  const full = read("full-results");
  matrix(full, [...cases.keys()], 3);
  for (const row of full) {
    parity(row);
    score(row);
  }
  console.log("All 36 conversations passed");
}
import { createHash } from "node:crypto";

const publication = read("publication");
for (const key of ["emptyBeforePublication", "publicationVisible", "readLeasePinned",
  "switchedWhileLeased", "generationCleanedAfterRelease"]) {
  assert.equal(publication[key], true, key);
}
assert.equal(publication.activeManifestAfterUnpublish, 0);
const cleanup = read("cleanup");
assert.equal(cleanup.activeTargets, 0);
assert.equal(cleanup.listeners, 0);
assert.equal(cleanup.objects.after, 0);
assert.equal(cleanup.sharedHealthy, 9);
assert.equal(cleanup.sharedHealthy, cleanup.sharedTotal);
assert.deepEqual(cleanup.sharedControlBefore, cleanup.sharedControlAfter);
assert.ok(cleanup.sharedControlAfter.references > 0);
assert.equal(cleanup.sharedControlAfter.finishReason, "stop");
for (const group of [cleanup.platformAfterUnpublish, cleanup.controlAfterUnpublish,
  cleanup.indexBeforeVolumeRemoval.shared]) {
  assert.ok(Object.values(group).every((count) => count === 0));
}
const sums = readFileSync(new URL("SHA256SUMS", import.meta.url), "utf8");
for (const line of sums.trim().split(/\r?\n/)) {
  const [digest, name] = line.split("  ");
  const data = readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(data).digest("hex"), digest, name);
}
console.log("Publication, cleanup and archive checks passed");
