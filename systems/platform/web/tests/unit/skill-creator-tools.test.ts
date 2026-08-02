import { describe, expect, it, vi } from "vitest";
import {
  CREATOR_TOOL_NAMES,
  createCreatorToolRegistry,
  type CreatorToolExecutionContext,
  type CreatorToolExecutionResult,
  type CreatorToolPorts,
} from "@/lib/skill-creator/tools";
import type { CreatorFileOperationResult } from "@/lib/skill-creator/file-operations";
import {
  CREATOR_PROTOCOL_VERSION,
  type CreatorEvaluationResult,
  type CreatorTestCase,
  type CreatorToolName,
} from "@/lib/skill-creator/contracts";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import { SKILL_ENTRYPOINT } from "@/lib/skills/types";
import type { SkillWorkingFile } from "@/lib/skills/types";

const SKILL_MD = `---
name: demo-skill
description: Demo skill.
---
Jawab ringkas.
`;

const VALID_VALIDATION = { status: "valid" as const, errors: [], warnings: [] };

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

function binaryFile(path: string): SkillWorkingFile {
  return {
    id: uuid(),
    path,
    mimeType: "image/png",
    byteSize: 4,
    checksum: "ab".repeat(32),
    isText: false,
    text: null,
    stagedFileToken: null,
    origin: { kind: "stored", fileId: uuid(), checksum: "ab".repeat(32) },
  };
}

function baseFiles() {
  return [file(SKILL_ENTRYPOINT, SKILL_MD)];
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

function ports() {
  return {
    applyFiles: vi.fn<CreatorToolPorts["applyFiles"]>(async (input) => ({
      files: input.files,
      operations: input.operations,
      validation: VALID_VALIDATION,
      rootChecksum: rootChecksum(input.files),
    })),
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
    runSandbox: vi.fn<CreatorToolPorts["runSandbox"]>(async () => ({
      requestId: uuid(),
      status: "passed",
      exitCode: 0,
      stdout: "",
      stderr: "",
      errorCode: null,
    })),
  };
}

function context(overrides: Partial<CreatorToolExecutionContext> = {}): CreatorToolExecutionContext {
  return {
    actorId: uuid(),
    scope: { kind: "platform" },
    signal: new AbortController().signal,
    files: baseFiles(),
    validation: VALID_VALIDATION,
    testCases: [],
    evaluationResults: [],
    target: { skillId: null, baselineRevisionId: null },
    ...overrides,
  };
}

function makeRegistry(overrides: Partial<Record<keyof CreatorToolPorts, unknown>> = {}) {
  const p = ports();
  for (const [key, value] of Object.entries(overrides)) {
    (p as Record<string, unknown>)[key] = value;
  }
  const toolRegistry = createCreatorToolRegistry(p);
  return { registry: toolRegistry, ports: p };
}

const CONTINUE_TOOLS: CreatorToolName[] = [
  "read_working_files",
  "apply_working_file_operations",
  "search_knowledge",
  "call_read_only_mcp",
  "define_test_cases",
  "run_validation",
  "run_behavioral_evaluation",
  "run_closed_sandbox_check",
];

function validArgsFor(name: CreatorToolName): Record<string, unknown> {
  switch (name) {
    case "read_working_files":
      return { paths: [SKILL_ENTRYPOINT] };
    case "apply_working_file_operations":
      return { operations: [{ id: uuid(), kind: "create", path: "references/guide.md", text: "# Guide\n", mimeType: "text/markdown" }] };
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
    case "run_closed_sandbox_check":
      return { argv: ["scripts/check.sh", "verify"], inputFiles: [] };
    default:
      return {};
  }
}

describe("Skill Creator fixed tool registry", () => {
  it("exposes model definitions whose names equal CREATOR_TOOL_NAMES in order", () => {
    const { registry } = makeRegistry();
    expect(registry.definitions.map((definition) => definition.name)).toEqual([...CREATOR_TOOL_NAMES]);
    for (const definition of registry.definitions) {
      expect(typeof definition.description).toBe("string");
      expect(definition.inputSchema).toBeTypeOf("object");
    }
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

  it.each<[string, Record<string, unknown>, keyof CreatorToolPorts | "noPort"]>([
    ["ask_admin", { question: "   " }, "noPort"],
    ["read_working_files", { paths: ["/etc/passwd"] }, "noPort"],
    ["apply_working_file_operations", { operations: [] }, "applyFiles"],
    ["search_knowledge", { query: "" }, "searchKnowledge"],
    ["call_read_only_mcp", { qualifiedName: "   " }, "callReadOnlyMcp"],
    ["define_test_cases", { testCases: [] }, "noPort"],
    ["run_validation", { unexpected: true }, "validate"],
    ["run_behavioral_evaluation", { testCaseIds: ["not-a-uuid"] }, "evaluate"],
    ["run_closed_sandbox_check", { argv: ["only-one"] }, "runSandbox"],
    ["report_ready", { summary: "   " }, "noPort"],
  ])("%s rejects invalid arguments through its strict schema before touching a port", async (name, args, port) => {
    const { registry, ports } = makeRegistry();
    await expect(registry.execute({ name: name as CreatorToolName, arguments: args }, context())).rejects.toThrow();
    if (port !== "noPort") expect(ports[port]).not.toHaveBeenCalled();
  });

  it("rejects unexpected keys on every strict handler input", async () => {
    const { registry } = makeRegistry();
    await expect(registry.execute(
      { name: "ask_admin", arguments: { question: "Lanjut?", extra: 1 } },
      context(),
    )).rejects.toThrow();
    await expect(registry.execute(
      { name: "read_working_files", arguments: { paths: [], extra: 1 } },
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

    const ready = await registry.execute(
      { name: "report_ready", arguments: { summary: "Siap.", caveats: ["Belum diuji sandbox"] } },
      context(),
    );
    expect(ready.kind).toBe("ready");
    expect(ready.status).toBe("ready");

    for (const name of CONTINUE_TOOLS) {
      const result = await registry.execute({ name, arguments: validArgsFor(name) }, context());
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

  it("run_validation surfaces the validator result and updates the snapshot validation", async () => {
    const { registry } = makeRegistry();
    const result = await registry.execute({ name: "run_validation", arguments: {} }, context());
    expect(result.validation).toEqual(VALID_VALIDATION);
    expect(result.events.some((event) => event.type === "validation_result")).toBe(true);
  });

  it("run_behavioral_evaluation builds the evaluation input from the trusted snapshot only", async () => {
    const { registry, ports } = makeRegistry();
    const ctx = context({ testCases: [testCase()], target: { skillId: "a".padEnd(36, "0") as string, baselineRevisionId: "b".padEnd(36, "0") as string } });
    const result = await registry.execute({ name: "run_behavioral_evaluation", arguments: {} }, ctx);
    expect(result.status).toBe("continue");
    const evaluateCall = ports.evaluate.mock.calls[0]?.[0];
    expect(evaluateCall).toMatchObject({
      targetSkillId: ctx.target.skillId,
      baselineRevisionId: ctx.target.baselineRevisionId,
      workingFiles: ctx.files,
      testCases: ctx.testCases,
      selectedTestCaseIds: [],
    });
    expect(result.evaluationResults).toHaveLength(1);
  });

  it("redacts bearer tokens or assigned secrets embedded in evaluation responses before emitting evaluation_result events", async () => {
    const { registry, ports } = makeRegistry();
    const seeded = evaluationResult();
    seeded.candidate.response = "Authorization: Bearer secret-eval-token";
    ports.evaluate.mockImplementation(async () => [seeded]);
    const result = await registry.execute(
      { name: "run_behavioral_evaluation", arguments: {} },
      context({ testCases: [testCase()] }),
    );
    const serialized = JSON.stringify(result.events);
    expect(serialized).not.toContain("secret-eval-token");
    expect(serialized).not.toContain("Bearer");
  });

  it("read_working_files never exposes storage locators or staged tokens", async () => {
    const { registry } = makeRegistry();
    const stored: SkillWorkingFile = {
      ...file("references/sop.md", "# SOP\n"),
      stagedFileToken: "00000000-0000-4000-8000-0000000000ff",
      origin: { kind: "stored", fileId: uuid(), checksum: "ab".repeat(32) },
    };
    const result = await registry.execute(
      { name: "read_working_files", arguments: { paths: [] } },
      context({ files: [...baseFiles(), stored] }),
    );
    const serialized = JSON.stringify(result.events);
    expect(serialized).not.toContain("stagedFileToken");
    expect(serialized).not.toContain("storageKey");
    expect(serialized).not.toContain("ab".repeat(32));
  });

  it("returns safe typed denial results for prohibited file requests and never calls applyFiles", async () => {
    const { registry, ports } = makeRegistry();
    const ctx = context();
    const skill = ctx.files.find((entry) => entry.path === SKILL_ENTRYPOINT)!;

    const deleteEntry = await registry.execute({
      name: "apply_working_file_operations",
      arguments: { operations: [{ id: uuid(), kind: "delete", path: SKILL_ENTRYPOINT, beforeChecksum: skill.checksum }] },
    }, ctx);
    expect(deleteEntry.kind).toBe("denied");
    if (deleteEntry.kind === "denied") expect(deleteEntry.code).toBe("CREATOR_SKILL_ENTRYPOINT_REQUIRED");
    expect(deleteEntry.files).toEqual(ctx.files);
    expect(deleteEntry.events.some((event) => event.type === "activity_failed")).toBe(true);

    const renameEntry = await registry.execute({
      name: "apply_working_file_operations",
      arguments: { operations: [{ id: uuid(), kind: "rename", from: SKILL_ENTRYPOINT, to: "docs/skill.md", beforeChecksum: skill.checksum }] },
    }, ctx);
    expect(renameEntry.kind).toBe("denied");

    const binaryCtx = context({ files: [...baseFiles(), binaryFile("assets/logo.png")] });
    const binary = binaryCtx.files.find((entry) => entry.path === "assets/logo.png")!;
    const binaryEdit = await registry.execute({
      name: "apply_working_file_operations",
      arguments: { operations: [{ id: uuid(), kind: "update", path: "assets/logo.png", beforeChecksum: binary.checksum, text: "x" }] },
    }, binaryCtx);
    expect(binaryEdit.kind).toBe("denied");
    if (binaryEdit.kind === "denied") expect(binaryEdit.code).toBe("CREATOR_BINARY_EDIT_DENIED");

    expect(ports.applyFiles).not.toHaveBeenCalled();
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

  it("returns safe typed denial results for prohibited sandbox requests and never calls runSandbox", async () => {
    const { registry, ports } = makeRegistry();

    const absolute = await registry.execute({
      name: "run_closed_sandbox_check",
      arguments: { argv: ["/bin/sh", "-c", "echo hi"], inputFiles: [] },
    }, context());
    expect(absolute.kind).toBe("denied");
    if (absolute.kind === "denied") expect(absolute.code).toBe("CREATOR_SANDBOX_ARGV_DENIED");

    const traversal = await registry.execute({
      name: "run_closed_sandbox_check",
      arguments: { argv: ["scripts/../escape.sh", "x"], inputFiles: [] },
    }, context());
    expect(traversal.kind).toBe("denied");

    expect(ports.runSandbox).not.toHaveBeenCalled();
  });

  it("classifies a thrown port error as a recoverable failed result without propagating it", async () => {
    const { registry, ports } = makeRegistry();
    ports.searchKnowledge.mockImplementation(async () => {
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
    ports.searchKnowledge.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(registry.execute(
      { name: "search_knowledge", arguments: { query: "PPID" } },
      context({ signal: controller.signal }),
    )).rejects.toThrow(/abort/i);
  });
});
