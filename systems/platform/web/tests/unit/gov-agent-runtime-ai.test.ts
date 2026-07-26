import { describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai/gateway";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import { classifyIntentWithAi, interpretWorkflowMessageWithAi } from "@/lib/gov-agent/runtime-ai";

const selectedSkillId = "00000000-0000-4000-8000-000000000021";
const otherSkillId = "00000000-0000-4000-8000-000000000022";

function generated(value: unknown) {
  return {
    text: JSON.stringify(value),
    totalDurationNs: 1,
    promptTokens: 1,
    completionTokens: 1,
  };
}

function live(): LiveGovAgent {
  return {
    institutionId: "00000000-0000-4000-8000-000000000001",
    agentId: "00000000-0000-4000-8000-000000000001",
    agentLockVersion: 1,
    name: "Gemastik",
    description: "",
    instructions: "LEGACY_AGENT_INSTRUCTIONS_MUST_NOT_ROUTE",
    fallbackMessage: "Tidak tersedia.",
    accessPolicies: [],
    documentPolicies: [],
    skills: [
      {
        id: selectedSkillId,
        ownerScope: "institution",
        institutionId: "00000000-0000-4000-8000-000000000011",
        name: "track-request",
        description: "Use when a citizen asks to track an existing request.",
        instructions:
          "TRACK_REQUEST_BODY: use bojonegoro/get-request-status for status checks.",
        fields: [],
        packageRevisionId: "00000000-0000-4000-8000-000000000031",
      },
      {
        id: otherSkillId,
        ownerScope: "platform",
        institutionId: null,
        name: "create-request",
        description: "Use when a citizen wants to create a new request.",
        instructions: "CREATE_REQUEST_BODY_MUST_STAY_UNLOADED",
        fields: [],
        packageRevisionId: "00000000-0000-4000-8000-000000000032",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "00000000-0000-4000-8000-000000000041",
        institutionId: "00000000-0000-4000-8000-000000000011",
        connectionId: "00000000-0000-4000-8000-000000000042",
        name: "get-request-status",
        runtimeName: "bojonegoro/get-request-status",
        description: "Read a request status.",
        inputSchema: { type: "object" },
        mutation: false,
        requiresConfirmation: false,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
    ],
  };
}

describe("agent-directed Skill decisions", () => {
  it("normalizes the Ollama-compatible form wire format", async () => {
    const gateway: AiGateway = {
      generate: vi.fn().mockResolvedValue(generated({
        decision: "provide",
        editField: "",
        values: "[]",
      })),
      embed: vi.fn(),
    };

    await expect(interpretWorkflowMessageWithAi({
      text: "Saya setuju",
      state: "collecting_fields",
      skill: live().skills[0],
      completedFields: [],
      gateway,
    })).resolves.toEqual({ decision: "provide", editField: null, values: [] });
  });

  it("normalizes the Ollama-compatible agent wire format before enforcing the Skill boundary", async () => {
    const generate = vi.fn()
      .mockResolvedValueOnce(generated({
        intent: "information",
        selectedSkillId,
        selectedSkillIds: [selectedSkillId, otherSkillId],
        statusLookupKind: "",
        safeNextQuestion: "",
        operation: "",
        toolRequest: "",
        directResponse: "Halo! Ada yang bisa saya bantu?",
      }));
    const gateway: AiGateway = { generate, embed: vi.fn() };

    await expect(classifyIntentWithAi("Halo", live(), undefined, gateway)).resolves.toMatchObject({
      intent: "information",
      selectedSkillId,
      selectedSkillIds: [selectedSkillId, otherSkillId],
      statusLookupKind: null,
      toolRequest: null,
      directResponse: "Halo! Ada yang bisa saya bantu?",
    });
  });

  it("lets the agent choose from all published Skill instructions", async () => {
    const generate = vi.fn()
      .mockResolvedValueOnce(generated({
        intent: "status",
        selectedSkillId,
        selectedSkillIds: [selectedSkillId],
        statusLookupKind: "ticket",
        safeNextQuestion: null,
        operation: null,
        toolRequest: {
          name: "bojonegoro/get-request-status",
          input: { ticket: "REQ-1" },
        },
        directResponse: null,
      }));
    const gateway: AiGateway = {
      generate,
      embed: vi.fn(),
    };

    const result = await classifyIntentWithAi(
      "Tolong cek status REQ-1",
      live(),
      undefined,
      gateway,
    );

    expect(result.selectedSkillId).toBe(selectedSkillId);
    expect(generate).toHaveBeenCalledTimes(1);

    const prompt = generate.mock.calls[0][0].prompt;
    expect(prompt).toContain("TRACK_REQUEST_BODY");
    expect(prompt).toContain("CREATE_REQUEST_BODY_MUST_STAY_UNLOADED");
    expect(prompt).toContain("bojonegoro/get-request-status");
    expect(prompt).not.toContain("LEGACY_AGENT_INSTRUCTIONS");
  });
});
