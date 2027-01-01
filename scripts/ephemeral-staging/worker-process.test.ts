import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyWorkerProcessRecord,
  parseProcStat,
  parseWorkerProcessRecord,
  readWorkerProcessRecordFile,
} from "./worker-process.ts";
import type { ProcessIdentity, WorkerProcessRecord } from "./worker-process.ts";

function statText(state: string, startTimeTicks: string, comm = "host-worker"): string {
  const fields = [state, ...Array.from({ length: 18 }, () => "0"), startTimeTicks];
  return `4242 (${comm}) ${fields.join(" ")} 0 0\n`;
}

void test("parser stat Linux menerima nama proses dengan spasi dan kurung", () => {
  const parsed = parseProcStat(statText("S", "98765", "my worker ) name"));
  assert.deepEqual(parsed, { state: "S", startTimeTicks: "98765" });
  assert.equal(parseProcStat("rusak"), null);
  assert.equal(parseProcStat("1 (x) S 0"), null);
});

void test("klasifikasi identitas proses mendeteksi PID reuse lintas boot dan waktu mulai", () => {
  const identity: ProcessIdentity = { bootId: "boot-a", startTimeTicks: "12345" };
  const record: WorkerProcessRecord = {
    schemaVersion: 2,
    pid: 4242,
    runKey: "100-1",
    stateRoot: "/state",
    bootId: "boot-a",
    startTimeTicks: "12345",
  };
  assert.equal(
    classifyWorkerProcessRecord(record, 4242, () => identity),
    "alive",
  );
  assert.equal(
    classifyWorkerProcessRecord(record, 4242, () => ({ ...identity, bootId: "boot-b" })),
    "reused",
  );
  assert.equal(
    classifyWorkerProcessRecord(record, 4242, () => ({ ...identity, startTimeTicks: "99999" })),
    "reused",
  );
  assert.equal(
    classifyWorkerProcessRecord(record, 4242, () => null),
    "dead",
  );
  assert.equal(
    classifyWorkerProcessRecord({ ...record, bootId: null, startTimeTicks: null }),
    "unknown",
  );
});

void test("parser record worker menerima v1, v2, dan pid polos serta menolak record rusak", () => {
  assert.deepEqual(parseWorkerProcessRecord({ schemaVersion: 1, pid: 9 }), {
    schemaVersion: 1,
    pid: 9,
    runKey: undefined,
    stateRoot: undefined,
    startedAt: undefined,
    bootId: undefined,
    startTimeTicks: undefined,
  });
  const v2 = parseWorkerProcessRecord({
    schemaVersion: 2,
    pid: 10,
    runKey: "100-1",
    stateRoot: "/state",
    startedAt: "2027-01-01T00:00:00.000Z",
    bootId: "boot-a",
    startTimeTicks: "1234",
  });
  assert.ok(v2);
  assert.equal(v2.bootId, "boot-a");
  assert.equal(
    parseWorkerProcessRecord({ schemaVersion: 2, pid: 10, startTimeTicks: "abc" }),
    null,
  );
  const root = mkdtempSync(path.join(tmpdir(), "worker-process-"));
  try {
    const plain = path.join(root, "plain");
    writeFileSync(plain, "123\n");
    assert.deepEqual(readWorkerProcessRecordFile(plain), { schemaVersion: 1, pid: 123 });
    const broken = path.join(root, "broken");
    writeFileSync(broken, "{rusak");
    assert.equal(readWorkerProcessRecordFile(broken), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
