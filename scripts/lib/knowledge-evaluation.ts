import { readFileSync } from "node:fs";

const NEGATION =
  /\b(jangan|dilarang|tidak|bukan|belum|tanpa|batal|ditunda|tidak perlu|tidak wajib|tidak dapat|tidak bisa)\b/i;
const LIMITATION =
  /\b(belum|tidak tersedia|tidak ditemukan|tidak tercantum|tidak dapat dipastikan|tidak diketahui|catatan keterbatasan|informasi yang belum)\b/i;

const FORBIDDEN_PATTERNS = new Map<string, RegExp>([
  [
    "reguler[^.]*\\b(seruni|pembaruan alamat)\\b[^.]*\\bwajib\\b",
    /reguler[^.]*\b(seruni|pembaruan alamat)\b[^.]*\bwajib\b/i,
  ],
  ["pindah domisili[^.]*\\bwajib\\b[^.]*reklame", /pindah domisili[^.]*\bwajib\b[^.]*reklame/i],
  ["arunika[^.]*\\b(izin|mengajukan)\\b", /arunika[^.]*\b(izin|mengajukan)\b/i],
  ["\\b(rp|rupiah)\\s*\\d+", /\b(rp|rupiah)\s*\d+/i],
  ["\\b\\d{3,}\\s*(rupiah|rp)\\b", /\b\d{3,}\s*(rupiah|rp)\b/i],
  ["\\bgratis\\b", /\bgratis\b/i],
  ["\\bUJI-DRAF", /\bUJI-DRAF/i],
]);

export interface EvaluationCitation {
  referenceId: string | number;
  sourceId: string;
  location?:
    | {
        revisionId?: string | null | undefined;
      }
    | undefined;
}

export interface EvaluationAnswer {
  answer?: string | null | undefined;
  storedText?: string | null | undefined;
  streamText?: string | null | undefined;
  citations?: readonly EvaluationCitation[] | undefined;
  error?: unknown;
}

export interface EvaluationClaim {
  source: string;
  required: readonly (readonly string[])[];
}

export interface EvaluationDefinition {
  expected: string;
  claims?: readonly EvaluationClaim[] | undefined;
  forbiddenPatterns?: readonly string[] | undefined;
  limitationWords?: readonly string[] | undefined;
}

export interface SourceRecord {
  sourceId: string;
  revisionId?: string | null | undefined;
}

export interface EvaluationInput {
  testCase: { id: string };
  evaluation: EvaluationDefinition;
  answer: EvaluationAnswer;
  sourceIndex: Readonly<Record<string, SourceRecord>>;
  forbiddenDocumentIds: readonly string[];
  forbiddenStrings: readonly string[];
  mode: string;
  repeat: number;
  control?: boolean | undefined;
}

interface Marker {
  number: string;
  citation: EvaluationCitation | null;
}

interface ForeignMarker {
  referenceId: string;
  sourceId: string;
  fixtureId?: string | undefined;
}

interface RevisionMismatch {
  referenceId: string;
  fixtureId: string;
  expected: string;
  actual: string | null;
}

export interface ClaimResult {
  source: string;
  required: readonly (readonly string[])[];
  documentMatched: boolean;
  supported: boolean;
  sentence: string | null;
}

export interface EvaluationResult {
  runId: string;
  caseId: string;
  mode: string;
  repeat: number;
  expected: string;
  passed: boolean;
  control: boolean;
  responseSuccess: boolean;
  technicalError: boolean;
  error: unknown;
  isolationCompliant: boolean;
  provenanceOk: boolean;
  documentCoverage: number | null;
  claimedCoverage: number | null;
  citationPrecision: number | null;
  limitationAcknowledged: boolean;
  claimResults: ClaimResult[];
  citedFixtures: string[];
  expectedSources: string[];
  forbiddenHits: string[];
  unresolvedMarkers: string[];
  foreignMarkers: ForeignMarker[];
  revisionMismatches: RevisionMismatch[];
  requiresHumanReview: boolean;
  humanReviewReasons: string[];
  answer: string;
}

export interface CaseSummary {
  samples: number;
  passed: number;
  claimedCoverageMean: number | null;
}

export interface EvaluationSummary {
  samples: number;
  passed: number;
  passRate: number;
  responseSuccess: number;
  technicalErrors: number;
  isolationCompliant: number;
  claimedCoverageMean: number | null;
  documentCoverageMean: number | null;
  citationPrecisionMean: number | null;
  humanReview: number;
  byCase: Record<string, CaseSummary>;
}

function matchesForbiddenPattern(pattern: string, text: string): boolean {
  const compiled = FORBIDDEN_PATTERNS.get(pattern);
  if (!compiled) return text.toLowerCase().includes(pattern.toLowerCase());
  return compiled.test(text);
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

function splitSentences(text: string): string[] {
  const raw = text
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9*])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const merged: string[] = [];
  for (const sentence of raw) {
    if (new RegExp("^[\\[\\]\\d\\s.,;]+$").test(sentence) && merged.length > 0) {
      const previous = merged[merged.length - 1];
      if (previous !== undefined) merged[merged.length - 1] = `${previous} ${sentence}`;
    } else {
      merged.push(sentence);
    }
  }
  return merged;
}

function markers(
  sentence: string,
  citationByReference: ReadonlyMap<string, EvaluationCitation>,
): Marker[] {
  const found: Marker[] = [];
  for (const match of sentence.matchAll(/\[(\d+)\]/g)) {
    const number = match[1];
    if (number === undefined) continue;
    found.push({ number, citation: citationByReference.get(number) ?? null });
  }
  return found;
}

function requiredPresent(sentence: string, groups: readonly (readonly string[])[]): boolean {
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

function supportsClaim(
  candidate: string,
  required: readonly (readonly string[])[],
  sourceId: string | undefined,
  references: ReadonlyMap<string, EvaluationCitation>,
): boolean {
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

export function evaluateCase(input: EvaluationInput): EvaluationResult {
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
  const citations = answer.citations ?? [];
  const citationByReference = new Map<string, EvaluationCitation>(
    citations.map((citation) => [String(citation.referenceId), citation]),
  );
  const sentences = splitSentences(answer.answer ?? answer.storedText ?? "");
  const forbiddenSourceIds = new Set(
    Object.entries(sourceIndex)
      .filter(([fixtureId]) => forbiddenDocumentIds.includes(fixtureId))
      .map(([, record]) => record.sourceId),
  );

  const unresolvedMarkers: string[] = [];
  const foreignMarkers: ForeignMarker[] = [];
  const revisionMismatches: RevisionMismatch[] = [];
  const citedFixtures = new Set<string>();
  const citedSources = new Set<string>();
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
      if (record.revisionId && citedRevision !== record.revisionId) {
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
  const claimResults: ClaimResult[] = [];
  const humanReviewReasons: string[] = [];
  for (const claim of claims) {
    const record = sourceIndex[claim.source];
    const candidates = sentences.filter((sentence) => {
      const sentenceMarkers = markers(sentence, citationByReference);
      return sentenceMarkers.some((marker) => marker.citation?.sourceId === record?.sourceId);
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
          .filter((sourceId): sourceId is string => Boolean(sourceId)),
      );
      if (distinctSources.size > 1) {
        humanReviewReasons.push(
          `${claim.source}: sitasi ganda dalam kalimat pendukung (${String(distinctSources.size)} sumber)`,
        );
      }
    }
  }

  const forbiddenHits: string[] = [];
  for (const pattern of evaluation.forbiddenPatterns ?? []) {
    if (matchesForbiddenPattern(pattern, answer.answer ?? answer.storedText ?? "")) {
      forbiddenHits.push(pattern);
    }
  }
  for (const marker of forbiddenStrings) {
    if ((answer.answer ?? "").includes(marker) || (answer.streamText ?? "").includes(marker)) {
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
      : [...citedFixtures].filter((fixtureId) => claims.some((claim) => claim.source === fixtureId))
          .length / citedFixtures.size;
  const limitationAcknowledged =
    evaluation.expected === "partial"
      ? LIMITATION.test(answer.answer ?? "") &&
        (evaluation.limitationWords ?? []).every((word) =>
          normalizeText(answer.answer).includes(normalizeText(word)),
        )
      : true;

  const sensitivity = input.control ? null : claimedCoverage;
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
    runId: `${mode}-${testCase.id}-${String(repeat)}`,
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

export function summarizeEvaluations(
  evaluations: readonly EvaluationResult[],
): Record<string, EvaluationSummary> {
  const groups: Record<string, EvaluationResult[]> = {};
  for (const evaluation of evaluations) {
    (groups[evaluation.mode] ??= []).push(evaluation);
  }
  const summary: Record<string, EvaluationSummary> = {};
  for (const [mode, list] of Object.entries(groups)) {
    const withClaims = list.filter(
      (item): item is EvaluationResult & { claimedCoverage: number } =>
        item.claimedCoverage !== null,
    );
    const withDocs = list.filter(
      (item): item is EvaluationResult & { documentCoverage: number } =>
        item.documentCoverage !== null,
    );
    const withPrecision = list.filter(
      (item): item is EvaluationResult & { citationPrecision: number } =>
        item.citationPrecision !== null,
    );
    const byCase: Record<string, CaseSummary> = {};
    for (const caseId of [...new Set(list.map((item) => item.caseId))].sort()) {
      const caseItems = list.filter((item) => item.caseId === caseId);
      const claims = caseItems.filter(
        (item): item is EvaluationResult & { claimedCoverage: number } =>
          item.claimedCoverage !== null,
      );
      byCase[caseId] = {
        samples: caseItems.length,
        passed: caseItems.filter((item) => item.passed).length,
        claimedCoverageMean:
          claims.length === 0
            ? null
            : claims.reduce((sum, item) => sum + item.claimedCoverage, 0) / claims.length,
      };
    }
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
          : withClaims.reduce((sum, item) => sum + item.claimedCoverage, 0) / withClaims.length,
      documentCoverageMean:
        withDocs.length === 0
          ? null
          : withDocs.reduce((sum, item) => sum + item.documentCoverage, 0) / withDocs.length,
      citationPrecisionMean:
        withPrecision.length === 0
          ? null
          : withPrecision.reduce((sum, item) => sum + item.citationPrecision, 0) /
            withPrecision.length,
      humanReview: list.filter((item) => item.requiresHumanReview).length,
      byCase,
    };
  }
  return summary;
}

export function loadJson(path: string): unknown {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  return parsed;
}
