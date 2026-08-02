import { describe, expect, it, vi } from "vitest";
import { sha256 } from "@/lib/skills/checksum";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { StoredSkillRevision, SkillWorkingFile } from "@/lib/skills/types";
import {
  CREATOR_EVALUATOR_BASELINE_REVISION_MISSING,
  CREATOR_EVALUATOR_RUBRIC_FAILED,
  CREATOR_EVALUATOR_TARGET_NOT_CITIZEN,
  buildEvaluationConfigurations,
  runCreatorBehavioralEvaluation,
  type CreatorEvaluationPorts,
} from "@/lib/skill-creator/evaluation";
import type { CreatorTestCase } from "@/lib/skill-creator/contracts";

type RunCaseInput = {
  live: LiveGovAgent;
  prompt: string;
  conversationId: string;
  signal: AbortSignal;
};

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function file(path: string, text: string): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: uuid(),
    path,
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" },
  };
}

function skillMarkdown(name: string, instructions = `Instruksi ${name}.`) {
  return `---\nname: ${name}\ndescription: Deskripsi ${name}.\n---\n${instructions}\n`;
}

function workingPackage(name: string): SkillWorkingFile[] {
  return [file("SKILL.md", skillMarkdown(name))];
}

function storedRevision(name: string, revisionId: string): StoredSkillRevision {
  const files = [file("SKILL.md", skillMarkdown(name))];
  return {
    skillId: "s1",
    packageId: "p1",
    revisionId,
    rootChecksum: "root",
    source: "manual",
    specFlavor: "generic",
    validation: { status: "valid", errors: [], warnings: [] },
    files: files.map((entry) => ({
      ...entry,
      stagedFileToken: null,
      storageKey: `store/${revisionId}/SKILL.md`,
    })),
  };
}

function liveAgent(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "a1",
    agentLockVersion: 1,
    name: "Agen PPID",
    description: "",
    instructions: "",
    fallbackMessage: "Maaf, tidak paham.",
    accessPolicies: [],
    documentPolicies: [],
    skills: [
      {
        id: "s1",
        name: "Permohonan",
        description: "Ajukan",
        instructions: "",
        fields: [],
        packageRevisionId: "r-active",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "t1",
        ownerScope: "institution",
        connectionId: "c1",
        name: "Cari",
        runtimeName: "ppid_search",
        description: "",
        inputSchema: {},
        mutation: false,
        requiresConfirmation: false,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
      {
        id: "t2",
        ownerScope: "institution",
        connectionId: "c1",
        name: "Submit",
        runtimeName: "ppid_submit_request",
        description: "",
        inputSchema: {},
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
    ],
    mcpEndpoints: [{ connectionId: "c1", url: "https://example.test/mcp", headers: {} }],
  };
}

function testCase(overrides: Partial<CreatorTestCase> = {}): CreatorTestCase {
  return {
    id: uuid(),
    name: "case",
    prompt: "Tolong bantu PPID.",
    criteria: [{ kind: "contains", value: "PPID" }],
    ...overrides,
  };
}

function ports(overrides: Partial<CreatorEvaluationPorts> = {}): CreatorEvaluationPorts {
  return {
    loadLive: async () => liveAgent(),
    loadRevision: vi.fn(),
    runCase: vi.fn(async () => ({ response: "PPID melayani publik transparan.", toolCalls: [] })),
    judgeRubric: vi.fn(async () => ({ passed: true, evidence: "Respons memenuhi rubrik." })),
    ...overrides,
  };
}

describe("buildEvaluationConfigurations", () => {
  it("rejects a target that is not a citizen skill of the runtime, defending against a leaked system-role skill", () => {
    const live = liveAgent();
    let captured: unknown;
    try {
      buildEvaluationConfigurations({
        live,
        targetSkillId: "system-role-workflow-skill",
        baselineRevision: null,
        workingFiles: workingPackage("working-skill"),
        candidateSkillId: "candidate-1",
      });
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({
      code: CREATOR_EVALUATOR_TARGET_NOT_CITIZEN,
      message: CREATOR_EVALUATOR_TARGET_NOT_CITIZEN,
    });
  });

  it("accepts a citizen-only live configuration", () => {
    const live = liveAgent();
    expect(() => buildEvaluationConfigurations({
      live,
      targetSkillId: "s1",
      baselineRevision: null,
      workingFiles: workingPackage("working-skill"),
      candidateSkillId: "unused",
    })).not.toThrow();
  });

  it("baseline for a new target is the live config without the candidate skill", () => {
    const live = liveAgent();
    const { candidate, baseline } = buildEvaluationConfigurations({
      live,
      targetSkillId: null,
      baselineRevision: null,
      workingFiles: workingPackage("working-skill"),
      candidateSkillId: "candidate-1",
    });

    expect(baseline.skills.some((skill) => skill.id === "candidate-1")).toBe(false);
    const projected = candidate.skills.find((skill) => skill.id === "candidate-1");
    expect(projected?.name).toBe("working-skill");
    expect(projected?.instructions).toContain("Instruksi working-skill");
  });

  it("existing target baseline injects the exact baseline revision even when a newer revision is active", async () => {
    const live = liveAgent();
    const loadRevision = vi.fn(async (input: { skillId: string; revisionId: string }) => {
      expect(input).toEqual({ skillId: "s1", revisionId: "r-old" });
      return storedRevision("old-baseline", "r-old");
    });
    const runCase = vi.fn(async (_input: RunCaseInput) => ({ response: "ok", toolCalls: [] }));

    const results = await runCreatorBehavioralEvaluation({
      targetSkillId: "s1",
      baselineRevisionId: "r-old",
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase()],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: { ...ports({ loadRevision, runCase }) },
    });

    expect(loadRevision).toHaveBeenCalledWith({ skillId: "s1", revisionId: "r-old" });
    expect(results).toHaveLength(1);

    const [candidateConfig, baselineConfig] = runCase.mock.calls.map((call) => call[0].live);
    expect(candidateConfig.skills.find((skill) => skill.id === "s1")?.name).toBe("working-skill");
    expect(baselineConfig.skills.find((skill) => skill.id === "s1")?.name).toBe("old-baseline");
    expect(baselineConfig.skills.find((skill) => skill.id === "s1")?.instructions).toContain("old-baseline");
  });

  it("candidate and baseline are deep clones and keep mutation tools out", () => {
    const live = liveAgent();
    const { candidate, baseline } = buildEvaluationConfigurations({
      live,
      targetSkillId: "s1",
      baselineRevision: storedRevision("old-baseline", "r-old"),
      workingFiles: workingPackage("working-skill"),
      candidateSkillId: "unused",
    });

    expect(candidate).not.toBe(baseline);
    expect(candidate).not.toBe(live);
    expect(baseline).not.toBe(live);
    expect(candidate.tools.every((tool) => !tool.mutation)).toBe(true);
    expect(baseline.tools.every((tool) => !tool.mutation)).toBe(true);
    expect(candidate.tools.length).toBe(1);
    expect(baseline.tools.length).toBe(1);

    candidate.skills[0]!.name = "mutated";
    expect(baseline.skills[0]!.name).toBe("old-baseline");
    expect(live.skills[0]!.name).toBe("Permohonan");
  });
});

describe("runCreatorBehavioralEvaluation — isolation", () => {
  it("uses different conversation IDs for candidate and baseline and never mutates the loaded live config", async () => {
    const live = liveAgent();
    const runCase = vi.fn(async (_input: RunCaseInput) => ({ response: "ok", toolCalls: [] }));
    const judgeRubric = vi.fn(async () => ({ passed: true, evidence: "e" }));

    const results = await runCreatorBehavioralEvaluation({
      targetSkillId: "s1",
      baselineRevisionId: "r-old",
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase()],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: {
        ...ports({
          loadLive: async () => live,
          loadRevision: async () => storedRevision("old-baseline", "r-old"),
          runCase,
          judgeRubric,
        }),
      },
    });

    expect(results).toHaveLength(1);
    const calls = runCase.mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((call) => call.conversationId)).size).toBe(2);
    expect(calls[0].conversationId).not.toBe(calls[1].conversationId);

    expect(live.skills).toHaveLength(1);
    expect(live.skills[0]!.name).toBe("Permohonan");
  });

  it("only invokes the four evaluation ports; nothing persists messages, events, evaluations, or working files", async () => {
    const loadLive = vi.fn(async () => liveAgent());
    const loadRevision = vi.fn(async () => storedRevision("old-baseline", "r-old"));
    const runCase = vi.fn(async () => ({ response: "PPID", toolCalls: ["ppid_search"] }));
    const judgeRubric = vi.fn(async () => ({ passed: true, evidence: "e" }));

    await runCreatorBehavioralEvaluation({
      targetSkillId: "s1",
      baselineRevisionId: "r-old",
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase()],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: { loadLive, loadRevision, runCase, judgeRubric },
    });

    expect(loadLive).toHaveBeenCalledTimes(1);
    expect(loadRevision).toHaveBeenCalledTimes(1);
    expect(runCase).toHaveBeenCalledTimes(2);
    expect(judgeRubric).not.toHaveBeenCalled();
  });
});

describe("runCreatorBehavioralEvaluation — criteria", () => {
  it("grades contains, not_contains, regex, tool_called, and tool_not_called deterministically with evidence", async () => {
    const runCase = vi.fn(async () => ({
      response: "PPID melayani publik transparan.",
      toolCalls: ["ppid_search"],
    }));
    const criterion = testCase({
      criteria: [
        { kind: "contains", value: "PPID" },
        { kind: "not_contains", value: "rahasia" },
        { kind: "regex", pattern: "^PPID", flags: "" },
        { kind: "tool_called", toolName: "ppid_search" },
        { kind: "tool_not_called", toolName: "ppid_submit_request" },
      ],
    });

    const [result] = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: [criterion],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: ports({ runCase }),
    });

    expect(result.candidate.passed).toBe(true);
    expect(result.candidate.errorCode).toBeNull();
    expect(result.candidate.criteria.map((entry) => entry.passed)).toEqual([true, true, true, true, true]);
    expect(result.candidate.criteria.map((entry) => entry.criterion)).toEqual(criterion.criteria);
    for (const entry of result.candidate.criteria) {
      expect(entry.evidence.length).toBeGreaterThan(0);
    }
  });

  it("case failures are normal passed:false results, not technical errors", async () => {
    const runCase = vi.fn(async () => ({ response: "maaf tidak tahu", toolCalls: [] }));
    const [result] = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase()],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: ports({ runCase }),
    });

    expect(result.candidate.passed).toBe(false);
    expect(result.candidate.errorCode).toBeNull();
    expect(result.candidate.criteria).toHaveLength(1);
    expect(result.candidate.criteria[0]!.passed).toBe(false);
  });

  it("rubric calls a structured judge and validates its result without hidden reasoning or credentials", async () => {
    const judgeRubric = vi.fn(async (input: {
      rubric: string;
      prompt: string;
      response: string;
      signal: AbortSignal;
    }) => {
      expect(Object.keys(input).sort()).toEqual(["prompt", "response", "rubric", "signal"]);
      return { passed: true, evidence: "Respons sopan dan lengkap." };
    });

    const [result] = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase({ criteria: [{ kind: "rubric", description: "Jawab dengan sopan." }] })],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: ports({ judgeRubric }),
    });

    expect(judgeRubric).toHaveBeenCalledTimes(2);
    expect(result.candidate.criteria[0]).toMatchObject({
      passed: true,
      evidence: "Respons sopan dan lengkap.",
    });
    expect(result.candidate.criteria[0]!.criterion).toEqual({ kind: "rubric", description: "Jawab dengan sopan." });
  });

  it("sanitizes untrusted judge evidence before storing it", async () => {
    const judgeRubric = vi.fn(async () => ({
      passed: true,
      evidence: "authorization: Bearer abc123-secret dan jawaban 3201abc.",
    }));
    const [result] = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase({ criteria: [{ kind: "rubric", description: "r" }] })],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: ports({ judgeRubric }),
    });

    expect(result.candidate.criteria[0]!.evidence).not.toContain("abc123-secret");
  });

  it("a rubric provider failure becomes a technical case error", async () => {
    const judgeRubric = vi.fn(async () => {
      throw new Error("judge unavailable");
    });
    const [result] = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase({ criteria: [{ kind: "rubric", description: "r" }] })],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: ports({ judgeRubric }),
    });

    expect(result.candidate.errorCode).toBe(CREATOR_EVALUATOR_RUBRIC_FAILED);
    expect(result.candidate.passed).toBe(false);
    expect(result.comparison.improved).toBe(false);
  });
});

describe("runCreatorBehavioralEvaluation — failures and cancellation", () => {
  it("provider failure in one side marks that case technical without overwriting prior results", async () => {
    const runCase = vi.fn(async (input: { live: LiveGovAgent }) => {
      const skill = input.live.skills.find((entry) => entry.id === "s1");
      if (skill?.name === "working-skill") throw new Error("provider down");
      return { response: "PPID", toolCalls: [] };
    });

    const results = await runCreatorBehavioralEvaluation({
      targetSkillId: "s1",
      baselineRevisionId: "r-old",
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase(), testCase()],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: {
        ...ports({ loadRevision: async () => storedRevision("old-baseline", "r-old"), runCase }),
      },
    });

    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result.candidate.errorCode).not.toBeNull();
      expect(result.candidate.passed).toBe(false);
      expect(result.baseline.passed).toBe(true);
      expect(result.comparison.candidatePassed).toBe(false);
      expect(result.comparison.improved).toBe(false);
      expect(result.comparison.summary).toContain("kandidat gagal secara teknis");
    }
  });

  it("cancellation stops the active pair and does not start the next case", async () => {
    const controller = new AbortController();
    const runCase = vi.fn((input: { signal: AbortSignal }) => new Promise<{ response: string; toolCalls: string[] }>((_resolve, reject) => {
      input.signal.addEventListener("abort", () => {
        reject(new DOMException("Operation aborted", "AbortError"));
      }, { once: true });
    }));

    const pending = runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase(), testCase()],
      selectedTestCaseIds: [],
      signal: controller.signal,
      ports: ports({ runCase }),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(runCase).toHaveBeenCalledTimes(2);
  });

  it("preserves input order and runs every case when the selection is empty", async () => {
    const cases = [
      testCase({ name: "a" }),
      testCase({ name: "b" }),
      testCase({ name: "c" }),
    ];

    const all = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: cases,
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: ports(),
    });
    expect(all.map((result) => result.testCaseId)).toEqual(cases.map((entry) => entry.id));

    const subset = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      workingFiles: workingPackage("working-skill"),
      testCases: cases,
      selectedTestCaseIds: [cases[2]!.id, cases[0]!.id],
      signal: new AbortController().signal,
      ports: ports(),
    });
    expect(subset.map((result) => result.testCaseId)).toEqual([cases[0]!.id, cases[2]!.id]);
  });

  it("sets improved only when the candidate passes and the baseline fails", async () => {
    const improvedCase = testCase();
    const runCase = vi.fn(async (input: { live: LiveGovAgent }) => {
      const skill = input.live.skills.find((entry) => entry.id === "candidate-1");
      return skill
        ? { response: "PPID", toolCalls: [] }
        : { response: "tidak tahu", toolCalls: [] };
    });

    const [improved] = await runCreatorBehavioralEvaluation({
      targetSkillId: null,
      baselineRevisionId: null,
      candidateSkillId: "candidate-1",
      workingFiles: workingPackage("working-skill"),
      testCases: [improvedCase],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: ports({ runCase }),
    });

    expect(improved.comparison.candidatePassed).toBe(true);
    expect(improved.comparison.baselinePassed).toBe(false);
    expect(improved.comparison.improved).toBe(true);
  });

  it("a missing baseline revision surfaces as a technical error carrying its code", async () => {
    const loadRevision = vi.fn(async () => null) as unknown as CreatorEvaluationPorts["loadRevision"];
    await expect(runCreatorBehavioralEvaluation({
      targetSkillId: "s1",
      baselineRevisionId: "r-missing",
      workingFiles: workingPackage("working-skill"),
      testCases: [testCase()],
      selectedTestCaseIds: [],
      signal: new AbortController().signal,
      ports: { ...ports({ loadRevision }) },
    })).rejects.toMatchObject({
      code: CREATOR_EVALUATOR_BASELINE_REVISION_MISSING,
      message: CREATOR_EVALUATOR_BASELINE_REVISION_MISSING,
    });
  });
});

describe("runCreatorBehavioralEvaluation — iteration", () => {
  it("allows four repeated evaluation calls without a completion counter", async () => {
    const testCases = [testCase(), testCase()];
    for (let i = 0; i < 4; i += 1) {
      const results = await runCreatorBehavioralEvaluation({
        targetSkillId: null,
        baselineRevisionId: null,
        workingFiles: workingPackage("working-skill"),
        testCases,
        selectedTestCaseIds: [],
        signal: new AbortController().signal,
        ports: ports(),
      });
      expect(results).toHaveLength(testCases.length);
    }
  });
});
