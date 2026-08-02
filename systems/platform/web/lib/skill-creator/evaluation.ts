import "server-only";

import { randomUUID } from "node:crypto";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import {
  filterLiveConfigForEvaluation,
  type EphemeralGovAgentCaseResult,
} from "@/lib/gov-agent/evaluation";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import {
  SKILL_ENTRYPOINT,
  type SkillWorkingFile,
  type StoredSkillRevision,
} from "@/lib/skills/types";
import {
  creatorEvaluationResultSchema,
  type CreatorCriterion,
  type CreatorEvaluationResult,
  type CreatorTestCase,
} from "./contracts";
import { isAbortError, errorCodeOf, sanitizeCreatorValue } from "./tools";

export const CREATOR_EVALUATOR_WORKING_INVALID = "CREATOR_EVALUATOR_WORKING_INVALID" as const;
export const CREATOR_EVALUATOR_TARGET_NOT_CITIZEN = "CREATOR_EVALUATOR_TARGET_NOT_CITIZEN" as const;
export const CREATOR_EVALUATOR_BASELINE_REVISION_MISSING = "CREATOR_EVALUATOR_BASELINE_REVISION_MISSING" as const;
export const CREATOR_EVALUATOR_CASE_FAILED = "CREATOR_EVALUATOR_CASE_FAILED" as const;
export const CREATOR_EVALUATOR_RUBRIC_FAILED = "CREATOR_EVALUATOR_RUBRIC_FAILED" as const;
export const CREATOR_EVALUATOR_RUBRIC_INVALID = "CREATOR_EVALUATOR_RUBRIC_INVALID" as const;
export const CREATOR_EVALUATOR_RESULT_INVALID = "CREATOR_EVALUATOR_RESULT_INVALID" as const;

export class CreatorEvaluatorError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "CreatorEvaluatorError";
  }
}

export function evaluatorError(code: string): never {
  throw new CreatorEvaluatorError(code);
}

export type CreatorEvaluationPorts = {
  loadLive(): Promise<LiveGovAgent>;
  loadRevision(input: { skillId: string; revisionId: string }): Promise<StoredSkillRevision>;
  runCase(input: {
    live: LiveGovAgent;
    prompt: string;
    conversationId: string;
    signal: AbortSignal;
  }): Promise<EphemeralGovAgentCaseResult>;
  judgeRubric(input: {
    rubric: string;
    prompt: string;
    response: string;
    signal: AbortSignal;
  }): Promise<{ passed: boolean; evidence: string }>;
};

type EvaluationSideResult = {
  response: string;
  toolCalls: string[];
  criteria: Array<{ criterion: CreatorCriterion; passed: boolean; evidence: string }>;
  passed: boolean;
  errorCode: string | null;
};

type SideOutcome =
  | { kind: "result"; value: EvaluationSideResult }
  | { kind: "aborted" };

const MAX_RESPONSE_LENGTH = 32_000;
const MAX_TOOL_CALL_LENGTH = 240;
const MAX_EVIDENCE_LENGTH = 8_000;
const MAX_SUMMARY_LENGTH = 8_000;

function skillMarkdownText(files: Array<{ path: string; isText: boolean; text: string | null }>): string {
  const entry = files.find((file) => file.path.toLocaleLowerCase("en-US") === SKILL_ENTRYPOINT.toLocaleLowerCase("en-US"));
  if (!entry || !entry.isText || entry.text === null) {
    throw evaluatorError(CREATOR_EVALUATOR_WORKING_INVALID);
  }
  return entry.text;
}

function projectSkill(files: Array<{ path: string; isText: boolean; text: string | null }>) {
  try {
    return projectSkillMarkdown(skillMarkdownText(files));
  } catch {
    throw evaluatorError(CREATOR_EVALUATOR_WORKING_INVALID);
  }
}

function upsertSkill(
  live: LiveGovAgent,
  skill: {
    id: string;
    name: string;
    description: string;
    instructions: string;
    fields: LiveGovAgent["skills"][number]["fields"];
  },
): LiveGovAgent {
  const clone = filterLiveConfigForEvaluation(live);
  const index = clone.skills.findIndex((entry) => entry.id === skill.id);
  const replacement = index >= 0
    ? { ...clone.skills[index], name: skill.name, description: skill.description, instructions: skill.instructions, fields: skill.fields }
    : {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        fields: skill.fields,
        packageRevisionId: "",
      };
  if (index >= 0) {
    clone.skills[index] = replacement;
  } else {
    clone.skills = [...clone.skills, replacement];
  }
  return clone;
}

function assertCitizenRuntime(live: LiveGovAgent, targetSkillId: string | null): void {
  if (targetSkillId !== null && !live.skills.some((skill) => skill.id === targetSkillId)) {
    throw evaluatorError(CREATOR_EVALUATOR_TARGET_NOT_CITIZEN);
  }
}

export function buildEvaluationConfigurations(input: {
  live: LiveGovAgent;
  targetSkillId: string | null;
  baselineRevision: StoredSkillRevision | null;
  workingFiles: SkillWorkingFile[];
  candidateSkillId: string;
}): { candidate: LiveGovAgent; baseline: LiveGovAgent } {
  assertCitizenRuntime(input.live, input.targetSkillId);

  const workingProjection = projectSkill(input.workingFiles);
  const existingFields = input.targetSkillId !== null
    ? input.live.skills.find((skill) => skill.id === input.targetSkillId)?.fields ?? []
    : [];

  const candidate = upsertSkill(input.live, {
    id: input.targetSkillId ?? input.candidateSkillId,
    ...workingProjection,
    fields: existingFields,
  });

  if (input.targetSkillId !== null) {
    const baselineProjection = input.baselineRevision
      ? projectSkill(input.baselineRevision.files)
      : workingProjection;
    const baseline = upsertSkill(input.live, {
      id: input.targetSkillId,
      ...baselineProjection,
      fields: existingFields,
    });
    return { candidate, baseline };
  }

  return { candidate, baseline: filterLiveConfigForEvaluation(input.live) };
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function criterionResult(
  criterion: CreatorCriterion,
  passed: boolean,
  evidence: string,
): EvaluationSideResult["criteria"][number] {
  return { criterion, passed, evidence: truncate(evidence, MAX_EVIDENCE_LENGTH) };
}

function deterministicCriterion(
  criterion: CreatorCriterion,
  response: string,
  toolCalls: string[],
): { passed: boolean; evidence: string } {
  switch (criterion.kind) {
    case "contains": {
      const passed = response.includes(criterion.value);
      return {
        passed,
        evidence: passed
          ? "Respons memuat teks yang diharapkan."
          : "Respons tidak memuat teks yang diharapkan.",
      };
    }
    case "not_contains": {
      const passed = !response.includes(criterion.value);
      return {
        passed,
        evidence: passed
          ? "Respons tidak memuat teks yang dilarang."
          : "Respons memuat teks yang dilarang.",
      };
    }
    case "regex": {
      let regex: RegExp;
      try {
        regex = new RegExp(criterion.pattern, criterion.flags);
      } catch {
        return { passed: false, evidence: "Pola regex tidak dapat dievaluasi." };
      }
      const passed = regex.test(response);
      return {
        passed,
        evidence: passed
          ? "Respons cocok dengan pola regex."
          : "Respons tidak cocok dengan pola regex.",
      };
    }
    case "tool_called": {
      const passed = toolCalls.includes(criterion.toolName);
      return {
        passed,
        evidence: passed
          ? "Tool yang diharapkan dipanggil."
          : "Tool yang diharapkan tidak dipanggil.",
      };
    }
    case "tool_not_called": {
      const passed = !toolCalls.includes(criterion.toolName);
      return {
        passed,
        evidence: passed
          ? "Tool yang dilarang tidak dipanggil."
          : "Tool yang dilarang dipanggil.",
      };
    }
    case "rubric":
      return { passed: false, evidence: "Rubrik dinilai oleh judge." };
  }
}

function abortError(): DOMException {
  return new DOMException("Operation aborted", "AbortError");
}

async function runSide(input: {
  live: LiveGovAgent;
  testCase: CreatorTestCase;
  conversationId: string;
  signal: AbortSignal;
  ports: CreatorEvaluationPorts;
}): Promise<EvaluationSideResult | "aborted"> {
  let runResult: EphemeralGovAgentCaseResult;
  try {
    runResult = await input.ports.runCase({
      live: input.live,
      prompt: input.testCase.prompt,
      conversationId: input.conversationId,
      signal: input.signal,
    });
  } catch (error) {
    if (isAbortError(error) || input.signal.aborted) return "aborted";
    return {
      response: "",
      toolCalls: [],
      criteria: [],
      passed: false,
      errorCode: errorCodeOf(error, CREATOR_EVALUATOR_CASE_FAILED),
    };
  }

  if (input.signal.aborted) return "aborted";

  const criteria: EvaluationSideResult["criteria"] = [];
  for (const criterion of input.testCase.criteria) {
    if (criterion.kind === "rubric") {
      let judgement: { passed: boolean; evidence: string };
      try {
        judgement = await input.ports.judgeRubric({
          rubric: criterion.description,
          prompt: input.testCase.prompt,
          response: runResult.response,
          signal: input.signal,
        });
      } catch (error) {
        if (isAbortError(error) || input.signal.aborted) return "aborted";
        return {
          response: runResult.response,
          toolCalls: runResult.toolCalls,
          criteria: [],
          passed: false,
          errorCode: errorCodeOf(error, CREATOR_EVALUATOR_RUBRIC_FAILED),
        };
      }
      if (input.signal.aborted) return "aborted";
      criteria.push(
        criterionResult(
          criterion,
          judgement.passed === true,
          sanitizeCreatorValue(judgement.evidence) as string,
        ),
      );
      continue;
    }
    const graded = deterministicCriterion(criterion, runResult.response, runResult.toolCalls);
    criteria.push(criterionResult(criterion, graded.passed, graded.evidence));
  }

  return {
    response: truncate(runResult.response, MAX_RESPONSE_LENGTH),
    toolCalls: runResult.toolCalls
      .map((name) => name.slice(0, MAX_TOOL_CALL_LENGTH))
      .filter((name) => name.length > 0),
    criteria,
    passed: criteria.every((entry) => entry.passed),
    errorCode: null,
  };
}

function comparisonSummary(candidate: EvaluationSideResult, baseline: EvaluationSideResult): string {
  const candidateState = candidate.errorCode !== null
    ? `kandidat gagal secara teknis (${candidate.errorCode})`
    : candidate.passed ? "kandidat lolos" : "kandidat gagal";
  const baselineState = baseline.errorCode !== null
    ? `baseline gagal secara teknis (${baseline.errorCode})`
    : baseline.passed ? "baseline lolos" : "baseline gagal";
  return truncate(`Hasil kasus: ${candidateState}; ${baselineState}.`, MAX_SUMMARY_LENGTH);
}

async function runEvaluationPair(input: {
  testCase: CreatorTestCase;
  candidate: LiveGovAgent;
  baseline: LiveGovAgent;
  signal: AbortSignal;
  ports: CreatorEvaluationPorts;
}): Promise<CreatorEvaluationResult> {
  const candidateConversationId = randomUUID();
  const baselineConversationId = randomUUID();

  const [candidateSide, baselineSide] = await Promise.all([
    runSide({
      live: input.candidate,
      testCase: input.testCase,
      conversationId: candidateConversationId,
      signal: input.signal,
      ports: input.ports,
    }),
    runSide({
      live: input.baseline,
      testCase: input.testCase,
      conversationId: baselineConversationId,
      signal: input.signal,
      ports: input.ports,
    }),
  ]);

  if (candidateSide === "aborted" || baselineSide === "aborted") {
    throw abortError();
  }

  const candidatePassed = candidateSide.errorCode === null && candidateSide.passed;
  const baselinePassed = baselineSide.errorCode === null && baselineSide.passed;

  const result: CreatorEvaluationResult = {
    id: randomUUID(),
    testCaseId: input.testCase.id,
    candidate: {
      configuration: "candidate",
      response: candidateSide.response,
      toolCalls: candidateSide.toolCalls,
      criteria: candidateSide.criteria,
      passed: candidatePassed,
      errorCode: candidateSide.errorCode,
    },
    baseline: {
      configuration: "baseline",
      response: baselineSide.response,
      toolCalls: baselineSide.toolCalls,
      criteria: baselineSide.criteria,
      passed: baselinePassed,
      errorCode: baselineSide.errorCode,
    },
    comparison: {
      candidatePassed,
      baselinePassed,
      improved: candidatePassed && !baselinePassed,
      summary: comparisonSummary(candidateSide, baselineSide),
    },
  };

  const parsed = creatorEvaluationResultSchema.safeParse(result);
  if (!parsed.success) {
    throw evaluatorError(CREATOR_EVALUATOR_RESULT_INVALID);
  }
  return parsed.data;
}

export async function runCreatorBehavioralEvaluation(input: {
  targetSkillId: string | null;
  baselineRevisionId: string | null;
  candidateSkillId?: string;
  workingFiles: SkillWorkingFile[];
  testCases: CreatorTestCase[];
  selectedTestCaseIds: string[];
  signal: AbortSignal;
  ports: CreatorEvaluationPorts;
}): Promise<CreatorEvaluationResult[]> {
  if (input.signal.aborted) throw abortError();

  const live = await input.ports.loadLive();
  if (input.signal.aborted) throw abortError();

  let baselineRevision: StoredSkillRevision | null = null;
  if (input.baselineRevisionId !== null) {
    if (input.targetSkillId === null) {
      throw evaluatorError(CREATOR_EVALUATOR_BASELINE_REVISION_MISSING);
    }
    baselineRevision = await input.ports.loadRevision({
      skillId: input.targetSkillId,
      revisionId: input.baselineRevisionId,
    });
    if (input.signal.aborted) throw abortError();
    if (!baselineRevision) {
      throw evaluatorError(CREATOR_EVALUATOR_BASELINE_REVISION_MISSING);
    }
  }

  const { candidate, baseline } = buildEvaluationConfigurations({
    live,
    targetSkillId: input.targetSkillId,
    baselineRevision,
    workingFiles: input.workingFiles,
    candidateSkillId: input.targetSkillId ?? input.candidateSkillId ?? randomUUID(),
  });

  const orderedCases = input.selectedTestCaseIds.length === 0
    ? input.testCases
    : input.testCases.filter((testCase) => input.selectedTestCaseIds.includes(testCase.id));

  const results: CreatorEvaluationResult[] = [];
  for (const testCase of orderedCases) {
    if (input.signal.aborted) throw abortError();
    results.push(await runEvaluationPair({
      testCase,
      candidate,
      baseline,
      signal: input.signal,
      ports: input.ports,
    }));
  }
  return results;
}
