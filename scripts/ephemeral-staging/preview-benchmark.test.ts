import assert from "node:assert/strict";
import test from "node:test";
import {
  computePreviewBenchmarkBudgets,
  parsePreviewBenchmarkSamples,
  renderPreviewBenchmarkReport,
} from "./preview-benchmark.ts";
import type { PreviewBenchmarkSamples } from "./preview-benchmark.ts";
import { isRecord } from "./util.ts";

const samples: PreviewBenchmarkSamples = {
  schemaVersion: 1,
  host: "ai-server",
  measuredAt: "2026-01-01T00:00:00Z",
  coldBuildMs: 30 * 60 * 1000,
  warmBuildMs: 6 * 60 * 1000,
  startupMs: 4 * 60 * 1000,
  cleanupMs: 5 * 60 * 1000,
  provisionMs: 8 * 60 * 1000,
  queueDrainMs: 6 * 60 * 1000,
};

void test("benchmark host menolak sampel tidak valid dan menghitung timeout dengan margin", () => {
  assert.throws(() => parsePreviewBenchmarkSamples({ ...samples, coldBuildMs: 0 }), /positif/);
  assert.throws(() => parsePreviewBenchmarkSamples({ ...samples, host: "" }), /host/);
  assert.throws(
    () => parsePreviewBenchmarkSamples({ ...samples, schemaVersion: 2 }),
    /schemaVersion/,
  );
  const budgets = computePreviewBenchmarkBudgets(samples);
  assert.equal(budgets.buildTimeoutMs, 45 * 60 * 1000);
  assert.equal(budgets.startupTimeoutMs, 8 * 60 * 1000);
  assert.equal(budgets.cleanupTimeoutMs, 15 * 60 * 1000);
  assert.equal(budgets.queueDrainTimeoutMs, 12 * 60 * 1000);
  assert.equal(budgets.provisionJobTimeoutMs, (12 + 15 + 45 + 8 + 10) * 60 * 1000);
  const report = renderPreviewBenchmarkReport(budgets);
  assert.equal(report["kind"], "pr-preview-benchmark");
  assert.equal(isRecord(report["margins"]), true);
  const recommended = report["recommendedBudgets"];
  assert.ok(isRecord(recommended));
  const workflow = recommended["workflowProvisionJob"];
  assert.ok(isRecord(workflow));
  assert.equal(workflow["timeoutMinutes"], 90);
});

void test("nilai minimum berlaku untuk host cepat", () => {
  const budgets = computePreviewBenchmarkBudgets({
    ...samples,
    coldBuildMs: 1000,
    warmBuildMs: 500,
    startupMs: 100,
    cleanupMs: 100,
    provisionMs: 100,
    queueDrainMs: 100,
  });
  assert.equal(budgets.buildTimeoutMs, 15 * 60 * 1000);
  assert.equal(budgets.startupTimeoutMs, 5 * 60 * 1000);
  assert.equal(budgets.cleanupTimeoutMs, 10 * 60 * 1000);
  assert.equal(budgets.queueDrainTimeoutMs, 10 * 60 * 1000);
});
