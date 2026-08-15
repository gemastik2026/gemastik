import { describe, expect, it, vi } from "vitest";
import {
  classifyGovAgentIntent,
  classifyGovAgentIntentFallback,
  detectGovAgentRoutingSignals,
  hasExplicitWorkflowIntent,
  looksLikeKnowledgeQuestion,
  preferSafeGovAgentIntent,
  shouldAttemptIntentClassification,
} from "@/lib/gov-agent/intent-router";
import { ScriptedModel } from "@/lib/gov-agent/scripted-model";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(): LiveGovAgent {
  const informationSkill: LiveGovAgent["skills"][number] = {
    id: "information-skill",
    name: "Permohonan Informasi Publik",
    description: "Pengajuan permohonan informasi publik.",
    instructions: "",
    fields: [],
    runtimeMetadata: { serviceCode: "information_request", submissionTool: "ppid.create_information_request" },
    packageRevisionId: "revision-1",
  };
  const objectionSkill: LiveGovAgent["skills"][number] = {
    id: "objection-skill",
    name: "Pengajuan Keberatan Informasi",
    description: "Pengajuan keberatan atas permohonan informasi.",
    instructions: "",
    fields: [],
    runtimeMetadata: { serviceCode: "objection", submissionTool: "ppid.create_objection" },
    packageRevisionId: "revision-1",
  };
  return {
    institutionId: "institution-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Agen Bojonegoro",
    description: "",
    instructions: "",
    fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [],
    skills: [informationSkill, objectionSkill],
    knowledge: [],
    tools: [
      {
        id: "information-tool",
        ownerScope: "institution",
        connectionId: "connection-1",
        name: "ppid.create_information_request",
        runtimeName: "ppid/ppid.create_information_request",
        description: "",
        inputSchema: {},
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
      {
        id: "objection-tool",
        ownerScope: "institution",
        connectionId: "connection-1",
        name: "ppid.create_objection",
        runtimeName: "ppid/ppid.create_objection",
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
    mcpEndpoints: [],
  };
}

describe("Gov-Agent intent router fallback", () => {
  it("recognizes informal service-start language and selects the live service", () => {
    const result = classifyGovAgentIntentFallback({
      live: live(),
      text: "Saya mau ngajuin permohonan informasi publik mengenai proyek jalan.",
    });

    expect(result.kind).toBe("service_start");
    expect(result.skill?.runtimeMetadata?.serviceCode).toBe("information_request");
    expect(result.source).toBe("fallback");
  });

  it("recognizes the shorter informal verb ajuin as a service start", () => {
    const result = classifyGovAgentIntentFallback({
      live: live(),
      text: "Gw mau ajuin permohonan informasi publik tentang proyek jalan.",
    });

    expect(result.kind).toBe("service_start");
    expect(result.skill?.runtimeMetadata?.serviceCode).toBe("information_request");
  });

  it("routes legacy PPID skills without persisted serviceCode", () => {
    const legacy = live();
    legacy.skills = legacy.skills.map((skill) => ({
      ...skill,
      runtimeMetadata: {
        ...skill.runtimeMetadata,
        serviceCode: undefined,
      },
    }));

    const result = classifyGovAgentIntentFallback({
      live: legacy,
      text: "Gue mau ajuin permohonan informasi tentang proyek perbaikan jalan.",
    });

    expect(result.kind).toBe("service_start");
    expect(result.skill?.name).toBe("Permohonan Informasi Publik");
  });

  it("keeps how-to questions on the knowledge path", () => {
    const text = "Bagaimana cara mengajukan permohonan informasi publik?";
    const result = classifyGovAgentIntentFallback({ live: live(), text });

    expect(result.kind).toBe("knowledge_question");
    expect(result.skill).toBeNull();
    expect(looksLikeKnowledgeQuestion(text)).toBe(true);
  });

  it("recognizes status lookup separately from a new service start", () => {
    const result = classifyGovAgentIntentFallback({
      live: live(),
      text: "Tolong cek status permohonan saya dengan nomor tiket 026/PPID/VII/2026.",
    });

    expect(result.kind).toBe("status_lookup");
    expect(result.skill).toBeNull();
  });

  it("recognizes natural status follow-up wording", () => {
    const text = "Eh gua lupa, beberapa hari yang lalu udah pernah ngajuin ini, statusnya sekarang apa ya?";
    const signals = detectGovAgentRoutingSignals(text);
    const result = classifyGovAgentIntentFallback({ live: live(), text });

    expect(signals.explicitStatusLookup).toBe(true);
    expect(result.kind).toBe("status_lookup");
  });

  it("leaves a generic question ambiguous instead of forcing knowledge search", () => {
    const result = classifyGovAgentIntentFallback({
      live: live(),
      text: "Bisa bantu saya dengan ini?",
    });

    expect(result.kind).toBe("ambiguous");
  });

  it("does not let a generic knowledge fallback override a valid status LLM result", () => {
    const text = "Eh gua lupa, beberapa hari yang lalu udah pernah ngajuin ini, statusnya sekarang apa ya?";
    const fallback = classifyGovAgentIntentFallback({ live: live(), text });
    const llm = {
      kind: "status_lookup" as const,
      skill: null,
      confidence: 0.99,
      source: "llm" as const,
    };

    expect(preferSafeGovAgentIntent(fallback, llm, text).kind).toBe("status_lookup");
  });

  it("clarifies when direct submission and how-to intent are mixed", () => {
    const text = "Saya ingin mengajukan permohonan, tapi bagaimana cara mengisinya?";
    const fallback = classifyGovAgentIntentFallback({ live: live(), text });
    const llm = {
      kind: "service_start" as const,
      skill: live().skills[0]!,
      confidence: 0.99,
      source: "llm" as const,
    };

    expect(fallback.kind).toBe("ambiguous");
    expect(preferSafeGovAgentIntent(fallback, llm, text).kind).toBe("ambiguous");
  });

  it("does not treat an informational question as a workflow start", () => {
    const text = "Apa syarat mengajukan keberatan informasi?";

    expect(hasExplicitWorkflowIntent(text)).toBe(true);
    expect(shouldAttemptIntentClassification(text)).toBe(true);
    expect(classifyGovAgentIntentFallback({ live: live(), text }).kind).toBe("knowledge_question");
  });

  it("accepts structured LLM routing only when the service exists in the live catalog", async () => {
    const result = await classifyGovAgentIntent({
      live: live(),
      text: "Saya akan memprosesnya sekarang.",
      model: new ScriptedModel([{
        kind: "text",
        text: JSON.stringify({
          intent: "service_start",
          serviceCode: "objection",
          confidence: 0.99,
        }),
      }]),
      signal: new AbortController().signal,
    });

    expect(result.kind).toBe("service_start");
    expect(result.skill?.runtimeMetadata?.serviceCode).toBe("objection");
    expect(result.source).toBe("llm");
  });

  it("records an internal fallback when structured output is invalid", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await classifyGovAgentIntent({
        live: live(),
        text: "Gw mau ajuin permohonan informasi publik.",
        model: new ScriptedModel([{ kind: "text", text: "bukan JSON intent" }]),
        signal: new AbortController().signal,
      });

      expect(result.kind).toBe("service_start");
      expect(result.source).toBe("fallback");
      expect(warning).toHaveBeenCalledWith(
        "gov-agent intent router fallback",
        expect.objectContaining({ reason: expect.stringMatching(/invalid_output|error/) }),
      );
    } finally {
      warning.mockRestore();
    }
  });
});
