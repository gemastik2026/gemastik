import { beforeEach, describe, expect, it, vi } from "vitest";

const CANDIDATE_CHECKSUM = "a".repeat(64);

const mockExecuteTurn = vi.hoisted(() => vi.fn());
const mockValidateManifest = vi.hoisted(() => vi.fn());
const mockLoadProductionConfig = vi.hoisted(() => vi.fn());

vi.mock("server-only", () => ({}));

import { runEvaluationTurn } from "@/lib/gov-agent/evaluation";

function capturedProductionContext() {
  return {
    model: "qwen3:14b",
    knowledgeScopes: ["source-1", "source-2"],
    mcpMappings: [
      { toolName: "knowledge_search", mutation: false },
      { toolName: "ppid_lookup_status", mutation: false },
    ],
    runtimePolicy: { maxTokens: 4096 },
  };
}

function turnInput(
  overrides: Partial<{
    configuration: "without_skill" | "with_skill";
    manifest: object | null;
    prompt: string;
    history: Array<{ role: string; content: string }>;
    seed: number | null;
  }> = {},
) {
  return {
    sessionId: "00000000-0000-4000-8000-000000000001",
    runId: "00000000-0000-4000-8000-000000000002",
    caseId: "00000000-0000-4000-8000-000000000003",
    repetition: 1,
    configuration: {
      kind: overrides.configuration ?? "with_skill",
      manifest: overrides.manifest ?? { rootChecksum: CANDIDATE_CHECKSUM },
    },
    prompt: overrides.prompt ?? "Test prompt for evaluation",
    inputIds: ["00000000-0000-4000-8000-000000000004"],
    seed: overrides.seed ?? null,
    history: overrides.history ?? [],
    toolResult: null,
  };
}

function fakePorts(production?: ReturnType<typeof capturedProductionContext>) {
  const prod = production ?? capturedProductionContext();
  mockLoadProductionConfig.mockResolvedValue(prod);
  mockValidateManifest.mockResolvedValue(true);
  mockExecuteTurn.mockImplementation(async (input: { config: object }) => {
    return {
      config: input.config,
      exposedScriptTools: (input.config as Record<string, unknown>).skillManifest
        ? ["evaluate-skill", "test-case"]
        : [],
      prompt: (input.config as Record<string, unknown>).skillManifest
        ? "Treat this according to SKILL.md rules"
        : "Regular prompt without skill manifest",
    };
  });

  return {
    workflow: { executeTurn: mockExecuteTurn },
    validateManifest: mockValidateManifest,
    loadProductionConfig: mockLoadProductionConfig,
  };
}

describe("runEvaluationTurn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards evaluation input and config to workflow executeTurn", async () => {
    const production = capturedProductionContext();
    const ports = fakePorts(production);
    const input = turnInput();

    const response = await runEvaluationTurn(input, ports);

    expect(mockLoadProductionConfig).toHaveBeenCalledOnce();
    expect(mockExecuteTurn).toHaveBeenCalledOnce();
    const callArg = mockExecuteTurn.mock.calls[0][0];
    expect(callArg.config.persistConversation).toBe(false);
    expect(callArg.runId).toBe(input.runId);
    expect(callArg.caseId).toBe(input.caseId);
    expect(callArg.sessionId).toBe(input.sessionId);
  });

  it("uses identical production configuration except the selected Skill manifest", async () => {
    const production = capturedProductionContext();
    const ports = fakePorts(production);
    const input = turnInput({
      configuration: "with_skill",
      manifest: { rootChecksum: CANDIDATE_CHECKSUM },
    });

    const evaluation = await runEvaluationTurn(input, ports) as {
      config: Record<string, unknown>;
    };

    expect(evaluation.config).toMatchObject({
      model: production.model,
      knowledgeScopes: production.knowledgeScopes,
      mcpMappings: production.mcpMappings,
      runtimePolicy: production.runtimePolicy,
    });
    expect(evaluation.config.skillManifest).toEqual({ rootChecksum: CANDIDATE_CHECKSUM });
    expect(evaluation.config.persistConversation).toBe(false);
  });

  it("supports without_skill without exposing any package tool", async () => {
    const ports = fakePorts();
    const input = turnInput({ configuration: "without_skill", manifest: null });

    const response = await runEvaluationTurn(input, ports) as {
      exposedScriptTools: string[];
      prompt: string;
    };

    expect(response.exposedScriptTools).toEqual([]);
    expect(response.prompt).not.toContain("SKILL.md");
  });

  it("passes seed to workflow executeTurn when provided", async () => {
    const ports = fakePorts();
    const input = turnInput({ seed: 42 });

    await runEvaluationTurn(input, ports);

    const callArg = mockExecuteTurn.mock.calls[0][0];
    expect(callArg.seed).toBe(42);
  });

  it("passes history to workflow executeTurn", async () => {
    const history = [
      { role: "user", content: "Previous message" },
      { role: "assistant", content: "Previous response" },
    ];
    const ports = fakePorts();
    const input = turnInput({ history });

    await runEvaluationTurn(input, ports);

    const callArg = mockExecuteTurn.mock.calls[0][0];
    expect(callArg.history).toEqual(history);
  });

  it("strips skillManifest when configuration is without_skill", async () => {
    const production = capturedProductionContext();
    const ports = fakePorts(production);
    const input = turnInput({
      configuration: "without_skill",
      manifest: { rootChecksum: "should-be-ignored" },
    });

    await runEvaluationTurn(input, ports);

    const callArg = mockExecuteTurn.mock.calls[0][0];
    expect(callArg.config.skillManifest).toBeNull();
    expect(callArg.config.persistConversation).toBe(false);
  });

  it("returns the raw workflow response unchanged", async () => {
    const ports = fakePorts();
    const input = turnInput();

    const response = await runEvaluationTurn(input, ports);

    expect(response).toHaveProperty("config");
    expect(response).toHaveProperty("exposedScriptTools");
    expect(response).toHaveProperty("prompt");
  });

  it("loads production config once per call", async () => {
    const ports = fakePorts();

    await runEvaluationTurn(turnInput({ configuration: "with_skill" }), ports);
    await runEvaluationTurn(turnInput({ configuration: "without_skill" }), ports);

    expect(mockLoadProductionConfig).toHaveBeenCalledTimes(2);
  });
});
