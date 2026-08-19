import { describe, expect, it, vi } from "vitest";
import {
  createCreatorToolRegistry,
  creatorTestCasesFingerprint,
  summarizeShellCommand,
  type CreatorToolExecutionContext,
  type CreatorToolPorts,
} from "@/lib/skill-creator/tools";
import {
  CREATOR_TOOL_NAMES,
  type CreatorEvaluationResult,
  type CreatorTestCase,
  type CreatorToolName,
} from "@/lib/skill-creator/contracts";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { SkillWorkingFile } from "@/lib/skills/types";
import type {
  CreatorSessionInfo,
  CreatorWorkspaceCommandOutcome,
  CreatorWorkspaceManager,
  CreatorWorkspaceSnapshot,
} from "@/lib/skill-creator/workspace-contracts";
import type { PinnedCreatorWorkflow } from "@/lib/skill-creator/workflow";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

const VALID_VALIDATION = { status: "valid" as const, errors: [], warnings: [] };

const SESSION_ID = "creator-session-test-0001";
const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-0000000000b3";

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

function baseFiles() {
  return [file(SKILL_ENTRYPOINT, SKILL_MD)];
}

function snapshot(version = 1, files: SkillWorkingFile[] = baseFiles()): CreatorWorkspaceSnapshot {
  return {
    workspaceVersion: version,
    rootChecksum: rootChecksum(files),
    files: files.map((entry) => ({
      id: entry.id,
      path: entry.path,
      mimeType: entry.mimeType,
      byteSize: entry.byteSize,
      checksum: entry.checksum,
      isText: entry.isText,
      text: entry.text,
      contentBase64: null,
    })),
  };
}

function sessionInfo(): CreatorSessionInfo {
  return {
    sessionId: SESSION_ID,
    workflowRevisionId: WORKFLOW_REVISION_ID,
    target: {
      agentId: "agent-1",
      skillId: null,
      packageId: null,
      baselineRevisionId: null,
      expectedLockVersion: 1,
    },
    snapshot: snapshot(1),
  };
}

function evaluationResult(testCaseId = uuid()): CreatorEvaluationResult {
  return {
    id: uuid(),
    testCaseId,
    candidate: {
      configuration: "candidate",
      response: "A",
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
  };
}

function testCase(name = "case"): CreatorTestCase {
  return {
    id: uuid(),
    name,
    prompt: "Jawab pertanyaan.",
    criteria: [{ kind: "contains", value: "PPID" }],
  };
}

function makeWorkflow(): PinnedCreatorWorkflow {
  return {
    skillId: uuid(),
    revisionId: WORKFLOW_REVISION_ID,
    rootChecksum: rootChecksum(baseFiles()),
    instructions: "You coordinate creation and revision of an Agent Skill package.",
    files: baseFiles(),
  };
}

function outcome(overrides: Partial<CreatorWorkspaceCommandOutcome> = {}): CreatorWorkspaceCommandOutcome {
  const promotedSnapshot = snapshot(2);
  return {
    execution: {
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      timedOut: false,
      resourceLimit: "none",
    },
    promoted: true,
    workspaceVersion: 2,
    snapshot: promotedSnapshot,
    rootChecksum: promotedSnapshot.rootChecksum,
    changedPaths: [SKILL_ENTRYPOINT],
    diff: { created: [], updated: [SKILL_ENTRYPOINT], deleted: [], renamed: [] },
    errorCode: null,
    ...overrides,
  };
}

function makeManager(executeShell?: ReturnType<typeof vi.fn>): CreatorWorkspaceManager {
  return {
    createSession: vi.fn(),
    getSession: vi.fn(async () => sessionInfo()),
    readStablePackage: vi.fn(),
    executeShell: executeShell ?? vi.fn(async () => outcome()),
    applyManualPatch: vi.fn(),
    stop: vi.fn(),
    sweepExpired: vi.fn(),
    cleanupOrphans: vi.fn(),
    dispose: vi.fn(),
  } as unknown as CreatorWorkspaceManager;
}

function makePorts(overrides: Partial<CreatorToolPorts> = {}): CreatorToolPorts {
  return {
    manager: makeManager(),
    workflow: makeWorkflow(),
    validate: vi.fn<CreatorToolPorts["validate"]>(async () => VALID_VALIDATION),
    searchKnowledge: vi.fn<CreatorToolPorts["searchKnowledge"]>(async () => ({
      availability: "available",
      text: "Temuan PPID.",
      citations: [{ sourceId: "src-1", title: "Sumber", location: { path: "a/b" } }],
    })),
    callReadOnlyMcp: vi.fn<CreatorToolPorts["callReadOnlyMcp"]>(async (input) => ({
      qualifiedName: input.input.qualifiedName,
      result: { rows: 3 },
    })),
    evaluate: vi.fn<CreatorToolPorts["evaluate"]>(async () => [evaluationResult()]),
    ...overrides,
  };
}

function context(overrides: Partial<CreatorToolExecutionContext> = {}): CreatorToolExecutionContext {
  return {
    actorId: uuid(),
    scope: { kind: "platform" },
    signal: new AbortController().signal,
    sessionId: SESSION_ID,
    workspaceVersion: 1,
    snapshot: snapshot(1),
    validation: VALID_VALIDATION,
    testCases: [],
    evaluationResults: [],
    target: { skillId: null, baselineRevisionId: null },
    ...overrides,
  };
}

function makeRegistry(overrides: Partial<CreatorToolPorts> = {}) {
  const ports = makePorts(overrides);
  const registry = createCreatorToolRegistry(ports);
  return { registry, ports };
}

function shellArgs(name: CreatorToolName): Record<string, unknown> {
  switch (name) {
    case "ask_admin":
      return { question: "Lanjut?" };
    case "exec_shell":
      return { command: "printf 'ok'" };
    case "search_knowledge":
      return { query: "PPID" };
    case "call_read_only_mcp":
      return { qualifiedName: "platform/search", arguments: {} };
    case "define_test_cases":
      return { testCases: [testCase()] };
    case "run_validation":
      return {};
    case "run_behavioral_evaluation":
      return {};
    case "report_ready":
      return { summary: "Siap." };
  }
}

describe("Skill Creator fixed tool registry", () => {
  it("registers exec_shell and removes file/sandbox tools", () => {
    const registry = createCreatorToolRegistry(makePorts());
    expect(registry.definitions.map((tool) => tool.name)).toEqual([
      "ask_admin", "exec_shell", "search_knowledge", "call_read_only_mcp",
      "define_test_cases", "run_validation", "run_behavioral_evaluation", "report_ready",
    ]);
    expect(registry.definitions.map((tool) => tool.name)).toEqual([...CREATOR_TOOL_NAMES]);
  });

  it("exposes no lifecycle, mutation, or credential capability", () => {
    const { registry } = makeRegistry();
    const forbidden = ["save", "publish", "archive", "restore", "duplicate", "delete_skill", "mutation", "credential"];
    for (const definition of registry.definitions) {
      for (const token of forbidden) {
        expect(definition.name).not.toContain(token);
      }
    }
  });

  it("returns shell output and promoted version without exposing a complete command in UI activity", async () => {
    const executeShell = vi.fn(async () => outcome());
    const manager = makeManager(executeShell);
    const { registry } = makeRegistry({ manager });
    const result = await registry.execute(
      { name: "exec_shell", arguments: { command: "printf 'ok'" } },
      { ...context(), sessionId: SESSION_ID, workspaceVersion: 1 },
    );
    expect(executeShell).toHaveBeenCalledWith(expect.objectContaining({
      command: "printf 'ok'",
      expectedWorkspaceVersion: 1,
    }));
    expect(result.contextItems[0]?.content).toEqual(expect.objectContaining({
      exitCode: 0,
      workspaceVersion: 2,
    }));
    expect(result.events.some((event) => event.type === "working_files_changed")).toBe(true);
    expect(JSON.stringify(result.events)).not.toContain("printf 'ok'");
  });

  it("calls manager.executeShell with the session identity, scope, actor, and abort signal", async () => {
    const controller = new AbortController();
    const executeShell = vi.fn(async () => outcome({
      promoted: false,
      workspaceVersion: 1,
      snapshot: snapshot(1),
      rootChecksum: snapshot(1).rootChecksum,
      changedPaths: [],
      diff: { created: [], updated: [], deleted: [], renamed: [] },
    }));
    const manager = makeManager(executeShell);
    const { registry } = makeRegistry({ manager });
    const ctx = context({
      actorId: "actor-1",
      scope: { kind: "institution", institutionId: "inst-1", institutionSlug: "kab-bojonegoro" },
      signal: controller.signal,
    });
    await registry.execute({ name: "exec_shell", arguments: { command: "ls" } }, ctx);
    expect(executeShell).toHaveBeenCalledWith({
      actorId: "actor-1",
      scope: { kind: "institution", institutionId: "inst-1", institutionSlug: "kab-bojonegoro" },
      sessionId: SESSION_ID,
      expectedWorkspaceVersion: 1,
      command: "ls",
      signal: controller.signal,
    });
  });

  it("does not emit working_files_changed for a no-op command that changes nothing", async () => {
    const manager = makeManager(vi.fn(async () => outcome({
      promoted: false,
      workspaceVersion: 1,
      snapshot: snapshot(1),
      rootChecksum: snapshot(1).rootChecksum,
      changedPaths: [],
      diff: { created: [], updated: [], deleted: [], renamed: [] },
    })));
    const registry = createCreatorToolRegistry(makePorts({ manager }));
    const result = await registry.execute(
      { name: "exec_shell", arguments: { command: "true" } },
      context(),
    );
    expect(result.kind).toBe("executed");
    expect(result.status).toBe("continue");
    expect(result.events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(result.events.some((event) => event.type === "activity_completed")).toBe(true);
  });

  it("maps a shell failure to the structured CREATOR_SHELL code and preserves the stable checkpoint", async () => {
    const stable = snapshot(1);
    const manager = makeManager(vi.fn(async () => outcome({
      execution: {
        exitCode: null,
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: true,
        resourceLimit: "none",
      },
      promoted: false,
      workspaceVersion: 1,
      snapshot: stable,
      rootChecksum: stable.rootChecksum,
      changedPaths: [],
      diff: { created: [], updated: [], deleted: [], renamed: [] },
      errorCode: "CREATOR_SHELL_TIMEOUT",
    })));
    const { registry } = makeRegistry({ manager });
    const result = await registry.execute(
      { name: "exec_shell", arguments: { command: "sleep 999" } },
      context(),
    );
    expect(result.kind).toBe("failed");
    expect(result.status).toBe("continue");
    if (result.kind === "failed") {
      expect(result.code).toBe("CREATOR_SHELL_TIMEOUT");
    }
    expect(result.events.some((event) => event.type === "activity_failed" && event.errorCode === "CREATOR_SHELL_TIMEOUT")).toBe(true);
    expect(result.events.some((event) => event.type === "working_files_changed")).toBe(false);
    expect(result.contextItems.some((item) => item.kind === "tool_error")).toBe(true);
    expect(result.contextItems.some((item) => item.kind === "tool_result" && item.content.workspaceVersion === 1)).toBe(true);
  });

  it("summarizeShellCommand reports only a binary category and length, never the command", () => {
    const summary = summarizeShellCommand("printf 'ok' && node -e 'console.log(1)'");
    expect(summary).toContain("shell");
    expect(summary).toContain("karakter");
    expect(summary).not.toContain("printf");
    expect(summary).not.toContain("console.log");

    expect(summarizeShellCommand("python3 scripts/run.py")).toContain("python3");
    expect(summarizeShellCommand("node index.js")).toContain("node");
    expect(summarizeShellCommand("bash run.sh")).toContain("bash");
  });

  it("never leaks the command into activity events or context for failed shell runs", async () => {
    const manager = makeManager(vi.fn(async () => outcome({
      execution: { exitCode: 1, stdout: "", stderr: "boom", stdoutTruncated: false, stderrTruncated: false, timedOut: false, resourceLimit: "none" },
      promoted: false,
      workspaceVersion: 1,
      snapshot: snapshot(1),
      rootChecksum: snapshot(1).rootChecksum,
      changedPaths: [],
      diff: { created: [], updated: [], deleted: [], renamed: [] },
      errorCode: null,
    })));
    const { registry } = makeRegistry({ manager });
    const result = await registry.execute(
      { name: "exec_shell", arguments: { command: "cat /etc/shadow" } },
      context(),
    );
    expect(result).toMatchObject({ kind: "failed", code: "CREATOR_SHELL_COMMAND_FAILED" });
    const serialized = JSON.stringify({ events: result.events, contextItems: result.contextItems });
    expect(serialized).not.toContain("/etc/shadow");
  });

  it("does not allow report_ready to hide a previous failed tool call", async () => {
    const contextWithFailure = context({
      contextItems: [{
        id: "00000000-0000-4000-8000-000000000099",
        kind: "tool_error",
        content: { tool: "exec_shell", code: "CREATOR_SHELL_COMMAND_FAILED", message: "gagal" },
      }],
    });
    const { registry } = makeRegistry();
    const result = await registry.execute(
      { name: "report_ready", arguments: { summary: "Siap.", caveats: [] } },
      contextWithFailure,
    );
    expect(result).toMatchObject({ kind: "denied", code: "CREATOR_NOT_READY", status: "continue" });
  });

  it("does not report ready when no behavioral test evidence exists", async () => {
    const { registry } = makeRegistry();
    const result = await registry.execute(
      { name: "report_ready", arguments: { summary: "Siap.", caveats: [] } },
      context({ testCases: [], evaluationResults: [] }),
    );
    expect(result).toMatchObject({ kind: "denied", code: "CREATOR_NOT_READY", status: "continue" });
    if (result.kind === "denied") expect(result.message).toContain("kasus uji");
  });

  it("reports ready only after every current behavioral test passes", async () => {
    const currentTest = testCase("current");
    const result = await createCreatorToolRegistry(makePorts()).execute(
      { name: "report_ready", arguments: { summary: "Skill siap ditinjau.", caveats: [] } },
      context({ testCases: [currentTest], evaluationResults: [evaluationResult(currentTest.id)] }),
    );
    expect(result).toMatchObject({ kind: "ready", status: "ready" });
    expect(result.events).toContainEqual(expect.objectContaining({ type: "ready" }));
  });

  it("rejects evidence whose workspace root is stale", async () => {
    const currentTest = testCase("current");
    const manager = makeManager();
    manager.getQualityLedger = vi.fn(() => ({
      testCases: [currentTest],
      testFingerprint: creatorTestCasesFingerprint([currentTest]),
      validation: { rootChecksum: "0".repeat(64), result: VALID_VALIDATION },
      evaluation: {
        rootChecksum: "0".repeat(64),
        testFingerprint: creatorTestCasesFingerprint([currentTest]),
        results: [evaluationResult(currentTest.id)],
      },
      toolErrors: [],
    }));
    const result = await createCreatorToolRegistry(makePorts({ manager })).execute(
      { name: "report_ready", arguments: { summary: "Siap.", caveats: [] } },
      context({ testCases: [currentTest], evaluationResults: [evaluationResult(currentTest.id)] }),
    );
    expect(result).toMatchObject({ kind: "denied", code: "CREATOR_NOT_READY" });
    if (result.kind === "denied") expect(result.message).toContain("validasi");
  });

  it("rejects a candidate failure even when validation and evidence are fresh", async () => {
    const currentTest = testCase("current");
    const failed = evaluationResult(currentTest.id);
    failed.comparison.candidatePassed = false;
    failed.candidate.passed = false;
    const manager = makeManager();
    manager.getQualityLedger = vi.fn(() => ({
      testCases: [currentTest],
      testFingerprint: creatorTestCasesFingerprint([currentTest]),
      validation: { rootChecksum: snapshot(1).rootChecksum, result: VALID_VALIDATION },
      evaluation: {
        rootChecksum: snapshot(1).rootChecksum,
        testFingerprint: creatorTestCasesFingerprint([currentTest]),
        results: [failed],
      },
      toolErrors: [],
    }));
    const result = await createCreatorToolRegistry(makePorts({ manager })).execute(
      { name: "report_ready", arguments: { summary: "Siap.", caveats: [] } },
      context({ testCases: [currentTest], evaluationResults: [failed] }),
    );
    expect(result).toMatchObject({ kind: "denied", code: "CREATOR_NOT_READY" });
    if (result.kind === "denied") expect(result.message).toContain("belum lolos");
  });

  it.each([
    ["ask_admin", { question: "   " }],
    ["exec_shell", { command: "   " }],
    ["search_knowledge", { query: "" }],
    ["call_read_only_mcp", { qualifiedName: "   " }],
    ["define_test_cases", { testCases: [] }],
    ["run_validation", { unexpected: true }],
    ["run_behavioral_evaluation", { testCaseIds: [42] }],
    ["report_ready", { summary: "   " }],
  ])("%s rejects invalid arguments through its strict schema before touching a port", async (name, args) => {
    const { registry } = makeRegistry();
    await expect(registry.execute({ name: name as CreatorToolName, arguments: args }, context())).rejects.toThrow();
  });

  it("rejects unexpected keys on every strict handler input", async () => {
    const { registry } = makeRegistry();
    await expect(registry.execute(
      { name: "ask_admin", arguments: { question: "Lanjut?", extra: 1 } },
      context(),
    )).rejects.toThrow();
    await expect(registry.execute(
      { name: "exec_shell", arguments: { command: "ls", extra: 1 } },
      context(),
    )).rejects.toThrow();
    await expect(registry.execute(
      { name: "report_ready", arguments: { summary: "Siap.", extra: 1 } },
      context(),
    )).rejects.toThrow();
    await expect(registry.execute(
      { name: "run_behavioral_evaluation", arguments: { testCaseIds: [], extra: 1 } },
      context(),
    )).rejects.toThrow();
  });

  it("returns waiting_admin for ask_admin, ready for report_ready, and continue for every other successful handler", async () => {
    const { registry } = makeRegistry();

    const ask = await registry.execute(
      { name: "ask_admin", arguments: { question: "Lanjut dengan draft?" } },
      context(),
    );
    expect(ask.kind).toBe("waiting_admin");
    expect(ask.status).toBe("waiting_admin");

    const readyCase = testCase("ready");
    const ready = await registry.execute(
      { name: "report_ready", arguments: { summary: "Siap.", caveats: [] } },
      context({ testCases: [readyCase], evaluationResults: [evaluationResult(readyCase.id)] }),
    );
    expect(ready.kind).toBe("ready");
    expect(ready.status).toBe("ready");

    for (const name of ["exec_shell", "search_knowledge", "call_read_only_mcp", "define_test_cases", "run_validation", "run_behavioral_evaluation"] as CreatorToolName[]) {
      const result = await registry.execute({ name, arguments: shellArgs(name) }, context());
      expect(result.status).toBe("continue");
    }
  });

  it("emits an admin_question event with the parsed question and context", async () => {
    const { registry } = makeRegistry();
    const result = await registry.execute(
      { name: "ask_admin", arguments: { question: "Lanjut?", context: "Draft sudah valid." } },
      context(),
    );
    const questionEvent = result.events.find((event) => event.type === "admin_question");
    expect(questionEvent).toMatchObject({ type: "admin_question", question: "Lanjut?", context: "Draft sudah valid." });
  });

  it("define_test_cases replaces the current case list instead of appending duplicates", async () => {
    const { registry } = makeRegistry();
    const replacement = [testCase("a"), testCase("b")];
    const ctx = context({ testCases: [testCase("a")] });
    const result = await registry.execute(
      { name: "define_test_cases", arguments: { testCases: replacement } },
      ctx,
    );
    expect(result.testCases).toEqual(replacement);
    expect(result.testCases.map((test) => test.name)).toEqual(["a", "b"]);
    const defined = result.events.find((event) => event.type === "test_cases_defined");
    expect(defined).toBeDefined();
  });

  it("normalizes readable model test-case labels into stable UUID identities", async () => {
    const { registry } = makeRegistry();
    const result = await registry.execute(
      {
        name: "define_test_cases",
        arguments: {
          testCases: [{
            id: "status-check-test",
            name: "Pemeriksaan status",
            prompt: "Bagaimana cara cek status permohonan?",
            criteria: [{ kind: "contains", value: "status" }],
          }],
        },
      },
      context(),
    );
    expect(result.testCases[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(result.testCases[0]?.id).not.toBe("status-check-test");
  });

  it("run_validation surfaces the validator result computed from the server snapshot", async () => {
    const validate = vi.fn<CreatorToolPorts["validate"]>(async () => VALID_VALIDATION);
    const { registry, ports } = makeRegistry({ validate });
    const result = await registry.execute({ name: "run_validation", arguments: {} }, context());
    expect(result.validation).toEqual(VALID_VALIDATION);
    expect(result.events.some((event) => event.type === "validation_result")).toBe(true);
    const validateInput = validate.mock.calls[0]?.[0];
    expect(validateInput?.files).toHaveLength(1);
    expect(validateInput?.files[0]?.path).toBe(SKILL_ENTRYPOINT);
    expect(validateInput?.files[0]?.origin.kind).toBe("workspace");
    expect(ports.manager.executeShell).not.toHaveBeenCalled();
  });

  it("run_behavioral_evaluation builds the evaluation input from the trusted snapshot only", async () => {
    const { registry, ports } = makeRegistry();
    const ctx = context({
      testCases: [testCase()],
      target: { skillId: "a".padEnd(36, "0") as string, baselineRevisionId: "b".padEnd(36, "0") as string },
    });
    const result = await registry.execute({ name: "run_behavioral_evaluation", arguments: {} }, ctx);
    expect(result.status).toBe("continue");
    const evaluateCall = (ports.evaluate as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(evaluateCall).toMatchObject({
      targetSkillId: ctx.target.skillId,
      baselineRevisionId: ctx.target.baselineRevisionId,
      testCases: ctx.testCases,
      selectedTestCaseIds: [],
    });
    expect(evaluateCall.workingFiles).toHaveLength(1);
    expect(evaluateCall.workingFiles[0]).toMatchObject({ path: SKILL_ENTRYPOINT, origin: { kind: "workspace" } });
    expect(result.evaluationResults).toHaveLength(1);
  });

  it("redacts bearer tokens or assigned secrets embedded in evaluation responses before emitting evaluation_result events", async () => {
    const { registry, ports } = makeRegistry();
    const seeded = evaluationResult();
    seeded.candidate.response = "Authorization: Bearer secret-eval-token";
    (ports.evaluate as ReturnType<typeof vi.fn>).mockImplementation(async () => [seeded]);
    const result = await registry.execute(
      { name: "run_behavioral_evaluation", arguments: {} },
      context({ testCases: [testCase()] }),
    );
    const serialized = JSON.stringify(result.events);
    expect(serialized).not.toContain("secret-eval-token");
    expect(serialized).not.toContain("Bearer");
  });

  it("returns safe typed denial results for prohibited MCP requests and never calls callReadOnlyMcp", async () => {
    const { registry, ports } = makeRegistry();

    const mutation = await registry.execute({
      name: "call_read_only_mcp",
      arguments: { qualifiedName: "platform/mutate_account", arguments: {} },
    }, context());
    expect(mutation.kind).toBe("denied");
    if (mutation.kind === "denied") expect(mutation.code).toBe("CREATOR_MCP_MUTATION_DENIED");

    const malformed = await registry.execute({
      name: "call_read_only_mcp",
      arguments: { qualifiedName: "missing-namespace", arguments: {} },
    }, context());
    expect(malformed.kind).toBe("denied");
    if (malformed.kind === "denied") expect(malformed.code).toBe("CREATOR_MCP_TOOL_NAME_INVALID");

    expect(ports.callReadOnlyMcp).not.toHaveBeenCalled();
  });

  it("classifies a thrown port error as a recoverable failed result without propagating it", async () => {
    const { registry, ports } = makeRegistry();
    (ports.searchKnowledge as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      throw new Error("provider down");
    });
    const result = await registry.execute(
      { name: "search_knowledge", arguments: { query: "PPID" } },
      context(),
    );
    expect(result.kind).toBe("failed");
    expect(result.status).toBe("continue");
    if (result.kind === "failed") {
      expect(result.code).toBe("CREATOR_KNOWLEDGE_FAILED");
      expect(result.events.some((event) => event.type === "activity_failed")).toBe(true);
      expect(result.contextItems.some((item) => item.kind === "tool_error")).toBe(true);
    }
  });

  it("rethrows abort errors so the orchestrator can emit a stopped event", async () => {
    const controller = new AbortController();
    const { registry, ports } = makeRegistry();
    (ports.searchKnowledge as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(registry.execute(
      { name: "search_knowledge", arguments: { query: "PPID" } },
      context({ signal: controller.signal }),
    )).rejects.toThrow(/abort/i);
  });

  it("rethrows workspace session loss and version conflict so the orchestrator can emit a safe event", async () => {
    const manager = makeManager(vi.fn(async () => {
      throw Object.assign(new Error("conflict"), { code: "CREATOR_WORKSPACE_CONFLICT" });
    }));
    const { registry } = makeRegistry({ manager });
    await expect(registry.execute(
      { name: "exec_shell", arguments: { command: "ls" } },
      context(),
    )).rejects.toMatchObject({ code: "CREATOR_WORKSPACE_CONFLICT" });
  });
});
