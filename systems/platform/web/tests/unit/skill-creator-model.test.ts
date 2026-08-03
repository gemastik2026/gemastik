import { describe, expect, it, vi } from "vitest";
import {
  createCreatorModel,
  CreatorModelError,
  type CreatorModelTurn,
} from "@/lib/skill-creator/model";
import {
  CREATOR_PROTOCOL_VERSION,
  creatorToolNameSchema,
  type CreatorRunRequest,
} from "@/lib/skill-creator/contracts";
import type { PinnedCreatorWorkflow } from "@/lib/skill-creator/workflow";
import type { CreatorWorkspaceSnapshot } from "@/lib/skill-creator/workspace-contracts";
import type { AiGateway } from "@/lib/ai/gateway";
import type { AiToolDefinition } from "@/lib/ai/types";
import { rootChecksum, sha256 } from "@/lib/skills/checksum";
import type { SkillWorkingFile } from "@/lib/skills/types";

const WORKFLOW = `You coordinate creation and revision of an Agent Skill package.

The available capabilities are exactly:
- ask_admin
- exec_shell
- search_knowledge
- call_read_only_mcp
- define_test_cases
- run_validation
- run_behavioral_evaluation
- report_ready`;

const TOOLS: AiToolDefinition[] = [
  { name: "ask_admin", description: "Menanyakan admin.", inputSchema: { type: "object" } },
  { name: "exec_shell", description: "Menjalankan shell.", inputSchema: { type: "object" } },
  { name: "search_knowledge", description: "Mencari pengetahuan.", inputSchema: { type: "object" } },
  { name: "call_read_only_mcp", description: "Memanggil MCP baca-saja.", inputSchema: { type: "object" } },
  { name: "define_test_cases", description: "Mendefinisikan kasus uji.", inputSchema: { type: "object" } },
  { name: "run_validation", description: "Menjalankan validasi.", inputSchema: { type: "object" } },
  { name: "run_behavioral_evaluation", description: "Evaluasi perilaku.", inputSchema: { type: "object" } },
  { name: "report_ready", description: "Melaporkan siap.", inputSchema: { type: "object" } },
];

const SESSION_ID = "creator-session-test-0001";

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

const workingFiles = [file("SKILL.md", "# Demo skill\nJawab ringkas.")];

const snapshot: CreatorWorkspaceSnapshot = {
  workspaceVersion: 1,
  rootChecksum: rootChecksum(workingFiles),
  files: workingFiles.map((entry) => ({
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

const request: CreatorRunRequest = {
  version: CREATOR_PROTOCOL_VERSION,
  sessionId: SESSION_ID,
  operationId: uuid(),
  expectedWorkspaceVersion: 1,
  scope: { kind: "platform" },
  mode: "autopilot",
  transcript: [],
  context: [],
  testCases: [],
  evaluationResults: [],
  boundaryInstruction: null,
};

const workflow: PinnedCreatorWorkflow = {
  skillId: uuid(),
  revisionId: uuid(),
  rootChecksum: snapshot.rootChecksum,
  instructions: WORKFLOW,
  files: workingFiles,
};

function gateway() {
  const toolTurn = vi.fn<AiGateway["toolTurn"]>(async () => ({
    content: "Saya akan memeriksa paket.",
    toolCalls: [{ name: "exec_shell", arguments: { command: "ls" } }],
    totalDurationNs: 1_000_000,
    promptTokens: 30,
    completionTokens: 12,
  }));
  return {
    generate: vi.fn(),
    embed: vi.fn(),
    toolTurn,
  };
}

function decide(model: ReturnType<typeof createCreatorModel>, overrides = {}) {
  return model.decide({
    request,
    workflow,
    snapshot,
    validation: { status: "valid", errors: [], warnings: [] },
    tools: TOOLS,
    signal: new AbortController().signal,
    ...overrides,
  });
}

describe("Creator model port", () => {
  it("maps gateway results to assistantContent, toolCalls, and usage", async () => {
    const g = gateway();
    const model = createCreatorModel(g);

    const turn = await decide(model);

    expect(turn).toEqual<CreatorModelTurn>({
      assistantContent: "Saya akan memeriksa paket.",
      toolCalls: [{ name: "exec_shell", arguments: { command: "ls" } }],
      usage: { promptTokens: 30, completionTokens: 12 },
    });
    expect(turn).not.toHaveProperty("totalDurationNs");
    expect(turn).not.toHaveProperty("thinking");
    expect(g.toolTurn).toHaveBeenCalledWith(expect.objectContaining({
      tools: TOOLS,
      signal: expect.any(AbortSignal),
    }));
  });

  it("builds messages from the pinned workflow and the server snapshot", async () => {
    const g = gateway();
    const model = createCreatorModel(g);

    await decide(model);

    const [input] = g.toolTurn.mock.calls[0] as [{ messages: Array<{ role: string; content: string }> }];
    expect(input.messages).toHaveLength(2);
    expect(input.messages[0]?.role).toBe("system");
    expect(input.messages[0]?.content).toContain(WORKFLOW);
    expect(input.messages[1]?.role).toBe("user");
    expect(input.messages[1]?.content).toContain("autopilot");
    expect(input.messages[1]?.content).toContain("# Demo skill");
  });

  it("preserves multiple tool calls for the orchestrator to reject", async () => {
    const g = gateway();
    g.toolTurn.mockImplementation(async () => ({
      content: "Dua panggilan.",
      toolCalls: [
        { name: "exec_shell", arguments: { command: "ls" } },
        { name: "search_knowledge", arguments: { query: "PPID" } },
      ],
      totalDurationNs: 1,
      promptTokens: 1,
      completionTokens: 1,
    }));
    const model = createCreatorModel(g);

    const turn = await decide(model);

    expect(turn.toolCalls).toHaveLength(2);
    expect(turn.toolCalls.map((call) => call.name)).toEqual([
      "exec_shell",
      "search_knowledge",
    ]);
  });

  it("rejects a tool name outside creatorToolNameSchema before orchestration", async () => {
    const g = gateway();
    g.toolTurn.mockImplementation(async () => ({
      content: "x",
      toolCalls: [{ name: "delete_everything", arguments: {} }],
      totalDurationNs: 1,
      promptTokens: 1,
      completionTokens: 1,
    }));
    const model = createCreatorModel(g);

    await expect(decide(model)).rejects.toBeInstanceOf(CreatorModelError);
    await expect(decide(model)).rejects.toMatchObject({ code: "CREATOR_TOOL_NAME_INVALID" });
  });

  it("accepts every tool name in the creator tool schema", () => {
    for (const name of creatorToolNameSchema.options) {
      expect(creatorToolNameSchema.safeParse(name).success).toBe(true);
    }
  });

  it("accepts exec_shell while rejecting the removed file and sandbox tools", () => {
    expect(creatorToolNameSchema.safeParse("exec_shell").success).toBe(true);
    expect(creatorToolNameSchema.safeParse("legacy_file_reader").success).toBe(false);
    expect(creatorToolNameSchema.safeParse("legacy_file_writer").success).toBe(false);
    expect(creatorToolNameSchema.safeParse("legacy_shell_checker").success).toBe(false);
  });
});
