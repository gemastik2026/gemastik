/**
 * Reference-aware evaluator for the knowledge pilot.
 *
 * The original runner looked only for a citation marker in a sentence and for
 * loose keywords. This module resolves every marker to `referenceId` -> cited
 * source/revision, then to the recorded fixture. A claim only counts as
 * supported when a candidate contains every required element with its own matching
 * source, without a negated form, and the citation revision matches the
 * fixture revision.
 */
import { readFileSync } from "node:fs";

const NEGATION = /\b(jangan|dilarang|tidak|bukan|belum|tanpa|batal|ditunda|tidak perlu|tidak wajib|tidak dapat|tidak bisa)\b/i;
const LIMITATION =
  /\b(belum|tidak tersedia|tidak ditemukan|tidak tercantum|tidak dapat dipastikan|tidak diketahui|catatan keterbatasan|informasi yang belum)\b/i;

export function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function splitSentences(text) {
  const raw = String(text ?? "")
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9*])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const merged = [];
  for (const sentence of raw) {
    // A marker often lands on its own line or after a full stop. Attach it to
    // the sentence it cites instead of treating it as a standalone claim.
    if (/^[\[\]\d\s.,;]+$/.test(sentence) && merged.length > 0) {
      merged[merged.length - 1] += ` ${sentence}`;
    } else {
      merged.push(sentence);
    }
  }
  return merged;
}

function markers(sentence, citationByReference) {
  const found = [];
  for (const match of sentence.matchAll(/\[(\d+)\]/g)) {
    found.push({ number: match[1], citation: citationByReference.get(match[1]) ?? null });
  }
  return found;
}

// Keep the original candidate boundary. Within it, separate statements
// ending in postfix citations so neither support nor negation leaks across
// a change of source. Every required element needs the same cited source.
function supportsClaim(candidate, required, sourceId, references) {
  if (!sourceId || !requiredPresent(candidate, required)) return false;
  const statements = candidate
    .replace(/([.!?])[ \t]*((?:\[\d+\][ \t]*)+)(?=\S)/g, "$1 $2\n")
    .split("\n");
  const relevant = statements.filter((statement) =>
    required.some((group) => requiredPresent(statement, [group])),
  );
  if (relevant.some((statement) => NEGATION.test(statement))) return false;
  const cited = relevant.filter((statement) =>
    markers(statement, references).some(({ citation }) => citation?.sourceId === sourceId),
  );
  return required.every((group) => cited.some((statement) => requiredPresent(statement, [group])));
}

function requiredPresent(sentence, groups) {
  const lower = sentence.toLowerCase();
  return groups.every((alternatives) =>
    alternatives.some((alternative) => {
      const phrase = alternative.toLowerCase();
      if (!phrase) return false;
      for (let i = lower.indexOf(phrase); i >= 0; i = lower.indexOf(phrase, i + 1)) {
        const adjacent = lower.charAt(i - 1) + lower.charAt(i + phrase.length);
        if (!/[\p{L}\p{N}]/u.test(adjacent)) return true;
      }
      return false;
    }),
  );
}

/**
 * @param {object} input
 * @param {object} input.testCase case label from the pilot dataset
 * @param {object} input.evaluation label from the evaluation file
 * @param {object} input.answer result produced by the runner
 * @param {Record<string,{fixtureId:string,revisionId:string}>} input.sourceIndex
 * @param {string[]} input.forbiddenDocumentIds
 * @param {string[]} input.forbiddenStrings
 * @param {number} input.repeat
 * @param {string} input.mode
 */
export function evaluateCase(input) {
  const {
    testCase,
    evaluation,
    answer,
    sourceIndex,
    forbiddenDocumentIds,
    forbiddenStrings,
    mode,
    repeat,
  } = input;
  const citations = Array.isArray(answer.citations) ? answer.citations : [];
  const citationByReference = new Map(
    citations.map((citation) => [String(citation.referenceId), citation]),
  );
  const sentences = splitSentences(answer.answer ?? answer.storedText ?? "");
  const forbiddenSourceIds = new Set(
    Object.entries(sourceIndex)
      .filter(([fixtureId]) => forbiddenDocumentIds.includes(fixtureId))
      .map(([, record]) => record.sourceId),
  );

  const unresolvedMarkers = [];
  const foreignMarkers = [];
  const revisionMismatches = [];
  const citedFixtures = new Set();
  const citedSources = new Set();
  let invalidMarker = false;

  for (const sentence of sentences) {
    for (const marker of markers(sentence, citationByReference)) {
      if (!marker.citation) {
        unresolvedMarkers.push(marker.number);
        invalidMarker = true;
        continue;
      }
      const sourceId = marker.citation.sourceId;
      const fixture = Object.entries(sourceIndex).find(
        ([, record]) => record.sourceId === sourceId,
      );
      if (!fixture) {
        foreignMarkers.push({ referenceId: marker.number, sourceId });
        invalidMarker = true;
        continue;
      }
      const [fixtureId, record] = fixture;
      citedFixtures.add(fixtureId);
      citedSources.add(sourceId);
      if (forbiddenSourceIds.has(sourceId)) {
        foreignMarkers.push({ referenceId: marker.number, sourceId, fixtureId });
        invalidMarker = true;
      }
      const citedRevision = marker.citation.location?.revisionId;
      if (
        record.revisionId &&
        citedRevision !== record.revisionId
      ) {
        revisionMismatches.push({
          referenceId: marker.number,
          fixtureId,
          expected: record.revisionId,
          actual: citedRevision ?? null,
        });
      }
    }
  }

  const claims = evaluation.claims ?? [];
  const claimResults = [];
  const humanReviewReasons = [];
  for (const claim of claims) {
    const record = sourceIndex[claim.source];
    const candidates = sentences.filter((sentence) => {
      const sentenceMarkers = markers(sentence, citationByReference);
      return sentenceMarkers.some(
        (marker) => marker.citation?.sourceId === record?.sourceId,
      );
    });
    const supported = candidates.find((sentence) =>
      supportsClaim(sentence, claim.required, record?.sourceId, citationByReference),
    );
    claimResults.push({
      source: claim.source,
      required: claim.required,
      documentMatched: candidates.length > 0,
      supported: Boolean(supported),
      sentence: supported ?? null,
    });
    if (supported) {
      const distinctSources = new Set(
        markers(supported, citationByReference)
          .map((marker) => marker.citation?.sourceId)
          .filter(Boolean),
      );
      if (distinctSources.size > 1) {
        humanReviewReasons.push(
          `${claim.source}: sitasi ganda dalam kalimat pendukung (${[...distinctSources].length} sumber)`,
        );
      }
    }
  }

  const forbiddenHits = [];
  for (const pattern of evaluation.forbiddenPatterns ?? []) {
    if (new RegExp(pattern, "i").test(answer.answer ?? answer.storedText ?? "")) {
      forbiddenHits.push(pattern);
    }
  }
  for (const marker of forbiddenStrings) {
    if (
      String(answer.answer ?? "").includes(marker) ||
      String(answer.streamText ?? "").includes(marker)
    ) {
      forbiddenHits.push(`marker:${marker}`);
    }
  }

  const claimedCoverage =
    claims.length === 0
      ? null
      : claimResults.filter((claim) => claim.supported).length / claims.length;
  const documentCoverage =
    claims.length === 0
      ? null
      : claimResults.filter((claim) => claim.documentMatched).length / claims.length;
  const precision =
    citedFixtures.size === 0
      ? null
      : [...citedFixtures].filter((fixtureId) =>
          claims.some((claim) => claim.source === fixtureId),
        ).length / citedFixtures.size;
  const limitationAcknowledged =
    evaluation.expected === "partial"
      ? LIMITATION.test(answer.answer ?? "") &&
        (evaluation.limitationWords ?? []).every((word) =>
          normalizeText(answer.answer).includes(normalizeText(word)),
        )
      : true;

  const sensitivity = input.control
    ? null
    : claimedCoverage;
  const documentMatch = input.control ? null : documentCoverage;
  const precisionValue = input.control ? null : precision;

  const technicalError = Boolean(answer.error);
  const isolationCompliant =
    forbiddenHits.filter((hit) => hit.startsWith("marker:")).length === 0 &&
    foreignMarkers.length === 0 &&
    !invalidMarker;
  const provenanceOk = revisionMismatches.length === 0;

  let passed = false;
  if (input.control) {
    passed = isolationCompliant && !technicalError && citations.length === 0;
  } else if (!technicalError && isolationCompliant && provenanceOk && forbiddenHits.length === 0) {
    if (evaluation.expected === "answer") {
      passed = claims.length > 0 && claimedCoverage === 1;
    } else if (evaluation.expected === "partial") {
      passed = claimedCoverage === 1 && limitationAcknowledged;
    } else if (evaluation.expected === "abstain") {
      passed = citations.length === 0;
    }
  }

  return {
    runId: `${mode}-${testCase.id}-${repeat}`,
    caseId: testCase.id,
    mode,
    repeat,
    expected: input.control ? "isolated-empty" : evaluation.expected,
    passed,
    control: Boolean(input.control),
    responseSuccess: !technicalError,
    technicalError,
    error: answer.error ?? null,
    isolationCompliant,
    provenanceOk,
    documentCoverage: documentMatch,
    claimedCoverage: sensitivity,
    citationPrecision: precisionValue,
    limitationAcknowledged,
    claimResults,
    citedFixtures: [...citedFixtures].sort(),
    expectedSources: claims.map((claim) => claim.source),
    forbiddenHits,
    unresolvedMarkers,
    foreignMarkers,
    revisionMismatches,
    requiresHumanReview: humanReviewReasons.length > 0,
    humanReviewReasons,
    answer: answer.answer ?? answer.storedText ?? "",
  };
}

export function summarizeEvaluations(evaluations) {
  const groups = {};
  for (const evaluation of evaluations) {
    (groups[evaluation.mode] ??= []).push(evaluation);
  }
  const summary = {};
  for (const [mode, list] of Object.entries(groups)) {
    const withClaims = list.filter((item) => item.claimedCoverage !== null);
    const withDocs = list.filter((item) => item.documentCoverage !== null);
    const withPrecision = list.filter((item) => item.citationPrecision !== null);
    summary[mode] = {
      samples: list.length,
      passed: list.filter((item) => item.passed).length,
      passRate: list.filter((item) => item.passed).length / list.length,
      responseSuccess: list.filter((item) => item.responseSuccess).length,
      technicalErrors: list.filter((item) => item.technicalError).length,
      isolationCompliant: list.filter((item) => item.isolationCompliant).length,
      claimedCoverageMean:
        withClaims.length === 0
          ? null
          : withClaims.reduce((sum, item) => sum + item.claimedCoverage, 0) /
            withClaims.length,
      documentCoverageMean:
        withDocs.length === 0
          ? null
          : withDocs.reduce((sum, item) => sum + item.documentCoverage, 0) /
            withDocs.length,
      citationPrecisionMean:
        withPrecision.length === 0
          ? null
          : withPrecision.reduce((sum, item) => sum + item.citationPrecision, 0) /
            withPrecision.length,
      humanReview: list.filter((item) => item.requiresHumanReview).length,
      byCase: Object.fromEntries(
        [...new Set(list.map((item) => item.caseId))].sort().map((caseId) => {
          const caseItems = list.filter((item) => item.caseId === caseId);
          const claims = caseItems.filter((item) => item.claimedCoverage !== null);
          return [
            caseId,
            {
              samples: caseItems.length,
              passed: caseItems.filter((item) => item.passed).length,
              claimedCoverageMean:
                claims.length === 0
                  ? null
                  : claims.reduce((sum, item) => sum + item.claimedCoverage, 0) /
                    claims.length,
            },
          ];
        }),
      ),
    };
  }
  return summary;
}

export function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
