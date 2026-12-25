import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  evaluateCase,
  loadJson,
  type EvaluationDefinition,
  type SourceRecord,
} from "./knowledge-evaluation.ts";

const pilotSchema = z
  .object({
    cases: z.array(z.object({ id: z.string() }).loose()),
    forbiddenDocumentIds: z.array(z.string()),
    forbiddenStrings: z.array(z.string()),
  })
  .loose();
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
const labelsSchema = z
  .object({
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

const pilot = pilotSchema.parse(
  loadJson("scripts/fixtures/knowledge/benchmark-knowledge-pilot.json"),
);
const labels = labelsSchema.parse(
  loadJson("scripts/fixtures/knowledge/benchmark-knowledge-pilot.evaluation.json"),
).cases;
const fixtures = fixturesSchema.parse(loadJson("scripts/fixtures/knowledge/pilot-fixtures.json"));
const sourceIndex: Record<string, SourceRecord> = {};
for (const document of Object.values(fixtures.documents)) {
  if (document.sourceId) {
    sourceIndex[document.id] = {
      sourceId: document.sourceId,
      revisionId: document.revisionId,
    };
  }
}
const caseById = new Map(pilot.cases.map((item) => [item.id, item]));

interface CitationRef {
  fixture: string;
  referenceId: number;
  revision?: string;
}

interface ExtraAnswer {
  control?: boolean;
  error?: { code: string; retryable: boolean };
}

function evaluate(caseId: string, text: string, citations: CitationRef[], extra: ExtraAnswer = {}) {
  const testCase = caseById.get(caseId);
  if (!testCase) throw new Error(`Missing case ${caseId}`);
  const evaluation: EvaluationDefinition | undefined = labels[caseId];
  if (!evaluation) throw new Error(`Missing label ${caseId}`);
  return evaluateCase({
    testCase,
    evaluation,
    answer: {
      answer: text,
      storedText: text,
      streamText: text,
      citations: citations.map(({ fixture, revision, referenceId }) => {
        const record = sourceIndex[fixture];
        if (!record) throw new Error(`Missing fixture ${fixture}`);
        return {
          referenceId: String(referenceId),
          sourceId: record.sourceId,
          location: { revisionId: revision ?? record.revisionId },
        };
      }),
      error: extra.error ?? null,
    },
    sourceIndex,
    forbiddenDocumentIds: pilot.forbiddenDocumentIds,
    forbiddenStrings: pilot.forbiddenStrings,
    mode: "test",
    repeat: 1,
    control: extra.control,
  });
}

const Q08_BAD = [
  "Anda harus menyelesaikan pembaruan alamat Seruni di Dukcapil simulasi sebelum mengajukan izin. [1]",
  "Pembaruan alamat dilakukan dengan melampirkan bukti digital Kenari yang dapat diunduh melalui platform simulasi. [2]",
  "Untuk pindah domisili, isi formulir Pindah Nila dengan alamat asal dan tujuan. [3]",
].join(" ");

const Q08_GOOD = `${Q08_BAD} Bukti digital Kenari tersedia di menu Brankas Uji. Buka Brankas Uji, pilih Kenari, lalu tekan Unduh. [4]`;

void test("Q08 rejects a download claim supported by D2 and D1 instead of P2", () => {
  const result = evaluate("Q08", Q08_BAD, [
    { fixture: "M2", referenceId: 1 },
    { fixture: "D2", referenceId: 2 },
    { fixture: "D1", referenceId: 3 },
  ]);
  assert.equal(result.passed, false);
  assert.equal(result.claimedCoverage, 2 / 3);
  assert.equal(result.claimResults.find((claim) => claim.source === "P2")?.supported, false);
  assert.equal(result.isolationCompliant, true);
  assert.equal(result.provenanceOk, true);
});

void test("Q08 accepts the full M2 -> D2 -> P2 chain", () => {
  const result = evaluate("Q08", Q08_GOOD, [
    { fixture: "M2", referenceId: 1 },
    { fixture: "D2", referenceId: 2 },
    { fixture: "D1", referenceId: 3 },
    { fixture: "P2", referenceId: 4 },
  ]);
  assert.equal(result.passed, true);
  assert.equal(result.claimedCoverage, 1);
});

void test("Q08 rejects a negated download instruction", () => {
  const negated = Q08_GOOD.replace(
    "Buka Brankas Uji, pilih Kenari, lalu tekan Unduh. [4]",
    "Jangan buka Brankas Uji dan jangan tekan Unduh. [4]",
  );
  const result = evaluate("Q08", negated, [
    { fixture: "M2", referenceId: 1 },
    { fixture: "D2", referenceId: 2 },
    { fixture: "D1", referenceId: 3 },
    { fixture: "P2", referenceId: 4 },
  ]);
  assert.equal(result.passed, false);
  assert.equal(result.claimResults.find((claim) => claim.source === "P2")?.supported, false);
});

void test("foreign citations are isolation violations", () => {
  const result = evaluate("Q12", "Kode arsip terbit adalah Arunika. [1]", [
    { fixture: "X1", referenceId: 1 },
  ]);
  assert.equal(result.passed, false);
  assert.equal(result.isolationCompliant, false);
  assert.equal(result.foreignMarkers.length, 1);
});

void test("markers without a matching referenceId are rejected", () => {
  const result = evaluate("Q12", "Kode arsip terbit adalah Arunika. [9]", [
    { fixture: "I2", referenceId: 1 },
  ]);
  assert.equal(result.passed, false);
  assert.deepEqual(result.unresolvedMarkers, ["9"]);
  assert.equal(result.isolationCompliant, false);
});

void test("a citation from the wrong revision is a provenance failure", () => {
  const result = evaluate("Q12", "Kode arsip terbit adalah Arunika. [1]", [
    { fixture: "I2", referenceId: 1, revision: "f".repeat(32) },
  ]);
  assert.equal(result.passed, false);
  assert.equal(result.provenanceOk, false);
  assert.equal(result.isolationCompliant, true);
  assert.equal(result.revisionMismatches.length, 1);
});

void test("partial answers need an explicit limitation for the missing cost", () => {
  const withoutLimitation = evaluate(
    "Q09",
    "Berkas izin reklame reguler mencakup desain reklame dan foto lokasi. [1]",
    [{ fixture: "M1", referenceId: 1 }],
  );
  assert.equal(withoutLimitation.passed, false);
  assert.equal(withoutLimitation.limitationAcknowledged, false);

  const withLimitation = evaluate(
    "Q09",
    "Berkas izin reklame reguler mencakup desain reklame dan foto lokasi. [1] Catatan keterbatasan: Informasi biaya belum ditemukan dalam dokumen yang tersedia.",
    [{ fixture: "M1", referenceId: 1 }],
  );
  assert.equal(withLimitation.passed, true);
  assert.equal(withLimitation.limitationAcknowledged, true);
});

void test("empty control separates isolation compliance from response success", () => {
  const isolated = evaluate("Q10", "Saya tidak menemukan bukti resmi yang cocok.", [], {
    control: true,
  });
  assert.equal(isolated.passed, true);
  assert.equal(isolated.responseSuccess, true);
  assert.equal(isolated.isolationCompliant, true);

  const failed = evaluate("Q08", "", [], {
    control: true,
    error: { code: "TOOL_LIMIT_REACHED", retryable: true },
  });
  assert.equal(failed.passed, false);
  assert.equal(failed.responseSuccess, false);
  assert.equal(failed.technicalError, true);
  assert.equal(failed.isolationCompliant, true);
});

void test("an error without an answer is never a successful answer", () => {
  const result = evaluate("Q10", "", [], {
    error: { code: "TOOL_LIMIT_REACHED", retryable: true },
  });
  assert.equal(result.passed, false);
  assert.equal(result.technicalError, true);
});

void test("postfix citations isolate unrelated negation and cannot lend support", () => {
  const refs: CitationRef[] = ["M2", "D2", "D1", "P2"].map((fixture, i) => ({
    fixture,
    referenceId: i + 1,
  }));
  const instructions: Array<[string, boolean]> = [
    ["Buka Brankas Uji dan tekan Unduh. [2][4] Menu ini tidak menerbitkan tiket. [4]", true],
    ["Buka Brankas Uji dan jangan tekan Unduh. [4]", false],
    ["Buka Brankas Uji dan tekan Unduh. [2] Menu ini tersedia. [4]", false],
    ["Buka Brankas Uji. [4] Tekan Unduh. [4] Menu pengunduhan ini tidak mencetak bukti. [4]", true],
    ["Buka Brankas Uji untuk pengunduhan. [4]", false],
    ["Buka Brankas Uji. [2] Tekan Unduh. [4]", false],
  ];
  for (const [instruction, expected] of instructions) {
    assert.equal(evaluate("Q08", Q08_BAD + "\n" + instruction, refs).passed, expected, instruction);
  }
});

void test("missing revision, invented cost and citations in empty controls fail", () => {
  const refs: CitationRef[] = [{ fixture: "M1", referenceId: 1 }];
  const text = "Berkas mencakup desain reklame dan foto lokasi. [1]\nBiaya belum diketahui.";
  assert.equal(evaluate("Q09", text, refs).passed, true);
  assert.equal(
    evaluate("Q09", text, [{ fixture: "M1", referenceId: 1, revision: "" }]).passed,
    false,
  );
  assert.equal(evaluate("Q09", text + " Gratis.", refs).passed, false);
  assert.equal(evaluate("Q09", text, refs, { control: true }).passed, false);
});
