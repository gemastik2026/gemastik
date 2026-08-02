import { describe, expect, it, vi } from "vitest";
import {
  runCreatorOperation,
  type CreatorOperationResult,
  type RunCreatorOperationInput,
} from "@/lib/skill-creator/orchestrator";
import type { CreatorModelTurn, CreatorModelPort } from "@/lib/skill-creator/model";
import {
  CREATOR_PROTOCOL_VERSION,
  creatorEventEnvelopeSchema,
  type CreatorEventEnvelope,
  type CreatorRequest,
  type CreatorToolName,
} from "@/lib/skill-creator/contracts";
import type {
  CreatorToolExecutionResult,
  CreatorToolExecutionContext,
} from "@/lib/skill-creator/tools";
import type { PinnedCreatorWorkflow } from "@/lib/skill-creator/workflow";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

const WORKFLOW_TEXT = `You coordinate creation and revision of an Agent Skill package.`;

let sequence = 0;
function uuid() {
  return `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function file(path: string, text: string): SkillWorkingFile {
  const bytes = new TextEncoder().encode(text);
  return {
    id: uuid(),
    path,
    mimeType: path.endsWith(".md") ? "text/markdown" : "text/plain",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" },
  };
}

function snapshot(files = [file(SKILL_ENTRYPOINT, SKILL_MD)]): SkillWorkingFile[] {
  return files;
}

function makeRequest(overrides: Partial<CreatorRequest> = {}): CreatorRequest {
  return {
    version: CREATOR_PROTOCOL_VERSION,
    sessionId: uuid(),
    operationId: uuid(),
    emitSessionStarted: true,
    scope: { kind: "platform" },
    workflowRevisionId: uuid(),
    target: { skillId: null, baselineRevisionId: null },
    mode: "autopilot",
    transcript: [],
    context: [],
    workingFiles: snapshot(),
    validation: { status: "valid", errors: [], warnings: [] },
    testCases: [],
    evaluationResults: [],
    boundaryInstruction: null,
    ...overrides,
  };
}

function makeWorkflow(): PinnedCreatorWorkflow {
  return {
    skillId: uuid(),
    revisionId: uuid(),
    rootChecksum: rootChecksum(snapshot()),
    instructions: WORKFLOW_TEXT,
    files: snapshot(),
  };
}

type ScriptedTurn = {
  assistantContent?: string;
  toolCalls?: Array<{ name: CreatorToolName; arguments: unknown }>;
  reject?: Error;
};

function scriptedModel(turns: ScriptedTurn[]) {
  const queue = [...turns];
  const decide = vi.fn<CreatorModelPort["decide"]>(async () => {
    const turn = queue.shift();
    if (!turn) throw new Error("Model script exhausted");
    if (turn.reject) throw turn.reject;
    return {
      assistantContent: turn.assistantContent ?? "",
      toolCalls: turn.toolCalls ?? [],
      usage: { promptTokens: 1, completionTokens: 1 },
    };
  });
  return { decide };
}

function executedResult(
  name: CreatorToolName,
  events: CreatorToolExecutionResult["events"],
  overrides: Partial<Pick<CreatorToolExecutionResult, "files" | "validation" | "testCases" | "evaluationResults" | "contextItems">> = {},
): CreatorToolExecutionResult {
  return {
    kind: "executed",
    status: "continue",
    events,
    files: snapshot(),
    validation: { status: "valid", errors: [], warnings: [] },
    testCases: [],
    evaluationResults: [],
    contextItems: [],
    ...overrides,
  };
}

function activityEvents(name: CreatorToolName) {
  const activityId = uuid();
  return [
    { type: "activity_started" as const, activityId, capability: name, title: "Aktivitas", detail: null },
    { type: "activity_completed" as const, activityId, capability: name, title: "Aktivitas", result: { ok: true } },
  ];
}

function scriptedRegistry(
  script: Partial<Record<CreatorToolName, CreatorToolExecutionResult>> & {
    dynamic?: (call: { name: CreatorToolName; arguments: unknown }, ctx: CreatorToolExecutionContext) => Promise<CreatorToolExecutionResult> | CreatorToolExecutionResult;
  } = {},
) {
  const execute = vi.fn(async (
    call: { name: CreatorToolName; arguments: unknown },
    ctx: CreatorToolExecutionContext,
  ): Promise<CreatorToolExecutionResult> => {
    if (script.dynamic) return script.dynamic(call, ctx);
    const entry = script[call.name];
    if (!entry) throw new Error(`No scripted result for ${call.name}`);
    return entry;
  });
  return {
    definitions: [{ name: "ask_admin", description: "x", inputSchema: { type: "object" } }],
    execute,
  };
}

async function collect(input: RunCreatorOperationInput) {
  const events: CreatorEventEnvelope[] = [];
  const iterator = runCreatorOperation(input);
  let result: CreatorOperationResult;
  while (true) {
    const step = await iterator.next();
    if (step.done) {
      result = step.value;
      break;
    }
    events.push(step.value);
  }
  return { events, result: result! };
}

function baseInput(overrides: Partial<RunCreatorOperationInput> = {}): RunCreatorOperationInput {
  return {
    request: makeRequest(),
    workflow: makeWorkflow(),
    model: scriptedModel([]),
    tools: scriptedRegistry(),
    signal: new AbortController().signal,
    actorId: uuid(),
    scope: { kind: "platform" },
    ...overrides,
  };
}

const sensitiveKey = /authorization|cookie|password|token|secret|credential|endpoint|api[_-]?key|reasoning|thinking|header/i;

function assertNoSensitiveKeys(value: unknown, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoSensitiveKeys(entry, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      expect(key, `${path}.${key}`).not.toMatch(sensitiveKey);
      assertNoSensitiveKeys(nested, `${path}.${key}`);
    }
  }
}

describe("Skill Creator operation orchestrator", () => {
  it("emits assistant text before its tool activity and sequences every envelope", async () => {
    const turn: ScriptedTurn = {
      assistantContent: "Saya akan memeriksa paket.",
      toolCalls: [{ name: "read_working_files", arguments: { paths: [SKILL_ENTRYPOINT] } }],
    };
    const input = baseInput({
      model: scriptedModel([turn]),
      tools: scriptedRegistry({ read_working_files: executedResult("read_working_files", activityEvents("read_working_files")) }),
    });

    const { events, result } = await collect(input);

    const assistantIndex = events.findIndex((event) => event.type === "assistant_message");
    const activityIndex = events.findIndex((event) => event.type === "activity_started");
    expect(assistantIndex).toBeGreaterThanOrEqual(0);
    expect(activityIndex).toBeGreaterThan(assistantIndex);
    expect(events[events.length - 1]?.type).toBe("operation_completed");
    expect(result.status).toBe("running");
    expect(result.continue).toBe(true);

    events.forEach((event, index) => {
      expect(creatorEventEnvelopeSchema.safeParse(event).success).toBe(true);
      expect(event.sequence).toBe(index);
      expect(event.operationId).toBe(input.request.operationId);
    });
  });

  it("executes at most one tool call per request", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "run_validation", arguments: {} }],
    };
    const registry = scriptedRegistry({ run_validation: executedResult("run_validation", activityEvents("run_validation")) });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { result } = await collect(input);

    expect(registry.execute).toHaveBeenCalledTimes(1);
    expect(result.continue).toBe(true);
  });

  it("rejects two tool calls with terminal CREATOR_MULTIPLE_TOOL_CALLS without running either", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [
        { name: "read_working_files", arguments: {} },
        { name: "search_knowledge", arguments: { query: "PPID" } },
      ],
    };
    const registry = scriptedRegistry({
      read_working_files: executedResult("read_working_files", activityEvents("read_working_files")),
      search_knowledge: executedResult("search_knowledge", activityEvents("search_knowledge")),
    });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { events, result } = await collect(input);

    expect(registry.execute).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_MULTIPLE_TOOL_CALLS")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("completes a model turn with no tool call with continue: true", async () => {
    const turn: ScriptedTurn = { assistantContent: "Tidak ada tool sekarang." };
    const registry = scriptedRegistry();
    const input = baseInput({ model: scriptedModel([turn]), tools: registry });

    const { events, result } = await collect(input);

    expect(registry.execute).not.toHaveBeenCalled();
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: true });
    expect(result.continue).toBe(true);
    expect(result.status).toBe("running");
  });

  it("emits admin_question then operation_completed with continue: false for ask_admin", async () => {
    const turn: ScriptedTurn = { toolCalls: [{ name: "ask_admin", arguments: { question: "Lanjut?" } }] };
    const askResult: CreatorToolExecutionResult = {
      kind: "waiting_admin",
      status: "waiting_admin",
      question: "Lanjut?",
      context: null,
      events: [{ type: "admin_question", messageId: uuid(), question: "Lanjut?", context: null }],
      files: snapshot(),
      validation: { status: "valid", errors: [], warnings: [] },
      testCases: [],
      evaluationResults: [],
      contextItems: [],
    };
    const input = baseInput({ model: scriptedModel([turn]), tools: scriptedRegistry({ ask_admin: askResult }) });

    const { events, result } = await collect(input);

    const questionIndex = events.findIndex((event) => event.type === "admin_question");
    expect(questionIndex).toBeGreaterThanOrEqual(0);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(events[questionIndex]!.sequence).toBeLessThan(events[events.length - 1]!.sequence);
    expect(result.status).toBe("waiting_admin");
    expect(result.continue).toBe(false);
  });

  it("emits ready then operation_completed with continue: false for report_ready", async () => {
    const turn: ScriptedTurn = { toolCalls: [{ name: "report_ready", arguments: { summary: "Siap." } }] };
    const readyResult: CreatorToolExecutionResult = {
      kind: "ready",
      status: "ready",
      summary: "Siap.",
      caveats: [],
      events: [{ type: "ready", summary: "Siap.", caveats: [] }],
      files: snapshot(),
      validation: { status: "valid", errors: [], warnings: [] },
      testCases: [],
      evaluationResults: [],
      contextItems: [],
    };
    const input = baseInput({ model: scriptedModel([turn]), tools: scriptedRegistry({ report_ready: readyResult }) });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "ready")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("ready");
    expect(result.continue).toBe(false);
  });

  it("produces stopped on abort without any partial file event", async () => {
    const turn: ScriptedTurn = {
      toolCalls: [{ name: "apply_working_file_operations", arguments: { operations: [{ id: uuid(), kind: "create", path: "references/guide.md", text: "x", mimeType: "text/plain" }] } }],
    };
    const controller = new AbortController();
    const registry = scriptedRegistry({
      dynamic: async (_call, ctx) => {
        await new Promise<void>((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
        throw new Error("unreachable");
      },
    });
    const input = baseInput({ model: scriptedModel([turn]), tools: registry, signal: controller.signal });

    const collecting = collect(input);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const { events, result } = await collecting;

    expect(events.some((event) => event.type === "stopped")).toBe(true);
    expect(events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(events.some((event) => event.type === "activity_completed")).toBe(false);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("stopped");
    expect(result.continue).toBe(false);
  });

  it("emits error and stops on an unrecoverable provider failure", async () => {
    const input = baseInput({
      model: scriptedModel([{ reject: new Error("provider down") }]),
    });

    const { events, result } = await collect(input);

    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_PROVIDER_FAILURE")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("emits error and stops before calling the model when the request or working package is invalid", async () => {
    const model = scriptedModel([]);
    const input = baseInput({
      model,
      request: makeRequest({ workingFiles: [file("references/extra.txt", "x")] }),
    });

    const { events, result } = await collect(input);

    expect(model.decide).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_WORKING_TREE_INVALID")).toBe(true);
    expect(events.some((event) => event.type === "operation_completed")).toBe(false);
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("emits CREATOR_REQUEST_INVALID for a request that fails the schema and closes with operation_completed", async () => {
    const model = scriptedModel([]);
    const input = baseInput({
      model,
      request: { ...makeRequest(), version: 2 } as unknown as CreatorRequest,
    });

    const { events, result } = await collect(input);

    expect(model.decide).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "error" && event.code === "CREATOR_REQUEST_INVALID")).toBe(true);
    expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: false });
    expect(result.status).toBe("error");
    expect(result.continue).toBe(false);
  });

  it("classifies Knowledge, MCP, evaluator, and sandbox operational failures as recoverable", async () => {
    const failures: Array<{ name: CreatorToolName; code: string }> = [
      { name: "search_knowledge", code: "CREATOR_KNOWLEDGE_FAILED" },
      { name: "call_read_only_mcp", code: "CREATOR_MCP_FAILED" },
      { name: "run_behavioral_evaluation", code: "CREATOR_EVALUATOR_FAILED" },
      { name: "run_closed_sandbox_check", code: "CREATOR_SANDBOX_FAILED" },
    ];

    for (const failure of failures) {
      const failedResult: CreatorToolExecutionResult = {
        kind: "failed",
        status: "continue",
        code: failure.code,
        message: "Gagal.",
        events: [{ type: "activity_failed", activityId: uuid(), capability: failure.name, title: "Aktivitas", errorCode: failure.code }],
        files: snapshot(),
        validation: { status: "valid", errors: [], warnings: [] },
        testCases: [],
        evaluationResults: [],
        contextItems: [{ id: uuid(), kind: "tool_error", content: { tool: failure.name, code: failure.code, message: "Gagal." } }],
      };
      const input = baseInput({
        model: scriptedModel([{ toolCalls: [{ name: failure.name, arguments: {} }] }]),
        tools: scriptedRegistry({ [failure.name]: failedResult } as Record<CreatorToolName, CreatorToolExecutionResult>),
      });

      const { events, result } = await collect(input);

      expect(events.some((event) => event.type === "activity_failed" && event.errorCode === failure.code)).toBe(true);
      expect(events[events.length - 1]).toMatchObject({ type: "operation_completed", continue: true });
      expect(result.status).toBe("running");
      expect(result.continue).toBe(true);
      expect(result.contextItems.some((item) => item.kind === "tool_error")).toBe(true);
    }
  });

  it("runs five sequential operations with four evaluation/file iterations before finishing on the fifth report_ready", async () => {
    const iteration: ScriptedTurn[] = [
      { toolCalls: [{ name: "run_behavioral_evaluation", arguments: {} }] },
      { toolCalls: [{ name: "apply_working_file_operations", arguments: { operations: [{ id: uuid(), kind: "create", path: "references/a.md", text: "a", mimeType: "text/plain" }] } }] },
      { toolCalls: [{ name: "run_behavioral_evaluation", arguments: {} }] },
      { toolCalls: [{ name: "apply_working_file_operations", arguments: { operations: [{ id: uuid(), kind: "create", path: "references/b.md", text: "b", mimeType: "text/plain" }] } }] },
      { toolCalls: [{ name: "report_ready", arguments: { summary: "Draft siap." } }] },
    ];
    const model = scriptedModel(iteration);

    const workingFilesChanged: CreatorToolExecutionResult["events"] = [
      ...activityEvents("apply_working_file_operations"),
      { type: "working_files_changed", operations: [], rootChecksum: rootChecksum(snapshot()), changedPaths: [] },
    ];
    const registry = scriptedRegistry({
      run_behavioral_evaluation: executedResult("run_behavioral_evaluation", activityEvents("run_behavioral_evaluation")),
      apply_working_file_operations: executedResult("apply_working_file_operations", workingFilesChanged),
      report_ready: {
        kind: "ready",
        status: "ready",
        summary: "Draft siap.",
        caveats: [],
        events: [{ type: "ready", summary: "Draft siap.", caveats: [] }],
        files: snapshot(),
        validation: { status: "valid", errors: [], warnings: [] },
        testCases: [],
        evaluationResults: [],
        contextItems: [],
      },
    });

    let request = makeRequest();
    const operationResults: CreatorOperationResult[] = [];
    for (let operation = 0; operation < 5; operation += 1) {
      const input = baseInput({
        request,
        model,
        tools: registry,
        signal: new AbortController().signal,
      });
      const { result } = await collect(input);
      operationResults.push(result);
      request = makeRequest({
        workingFiles: result.workingFiles,
        validation: result.validation,
        testCases: result.testCases,
        evaluationResults: result.evaluationResults,
        context: result.contextItems,
      });
    }

    expect(operationResults).toHaveLength(5);
    expect(registry.execute).toHaveBeenCalledTimes(5);
    for (const result of operationResults.slice(0, 4)) {
      expect(result.continue).toBe(true);
      expect(result.status).toBe("running");
    }
    expect(operationResults[4]).toMatchObject({ status: "ready", continue: false });
  });

  it("never places thinking, reasoning, headers, credentials, endpoints, or cookies in event payloads", async () => {
    const leakyResult = executedResult("run_behavioral_evaluation", [
      { type: "activity_started", activityId: uuid(), capability: "run_behavioral_evaluation", title: "Aktivitas", detail: null },
      {
        type: "activity_completed",
        activityId: uuid(),
        capability: "run_behavioral_evaluation",
        title: "Aktivitas",
        result: {
          data: {
            authorization: "Bearer secret-token",
            cookie: "session=1",
            endpoint: "https://internal.example",
            thinking: "hidden",
            reasoning: "hidden",
            credential: "pw",
            "x-api-key": "k",
            header: "h",
          },
          note: "Authorization: Bearer secret-token",
        },
      },
      {
        type: "evaluation_result",
        id: uuid(),
        testCaseId: uuid(),
        candidate: {
          configuration: "candidate",
          response: "Authorization: Bearer secret-eval-token",
          toolCalls: [],
          criteria: [],
          passed: true,
          errorCode: null,
        },
        baseline: {
          configuration: "baseline",
          response: "B",
          toolCalls: [],
          criteria: [],
          passed: false,
          errorCode: null,
        },
        comparison: {
          candidatePassed: true,
          baselinePassed: false,
          improved: true,
          summary: "Lebih baik.",
        },
      },
    ]);
    const input = baseInput({
      model: scriptedModel([{ assistantContent: "Riset.", toolCalls: [{ name: "run_behavioral_evaluation", arguments: {} }] }]),
      tools: scriptedRegistry({ run_behavioral_evaluation: leakyResult }),
    });

    const { events } = await collect(input);

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(creatorEventEnvelopeSchema.safeParse(event).success).toBe(true);
      if (event.type === "activity_completed") {
        assertNoSensitiveKeys(event.result, "$.activity_completed.result");
      }
      if (event.type === "evaluation_result") {
        assertNoSensitiveKeys(event, "$.evaluation_result");
      }
    }
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("secret-token");
    expect(serialized).not.toContain("secret-eval-token");
    expect(serialized).not.toContain("session=1");
  });
});
