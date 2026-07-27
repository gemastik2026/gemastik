import { describe, expect, it, vi } from "vitest";
import { runGovAgentWorkflow } from "@/lib/gov-agent/workflow";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { TurnInput, WorkflowSnapshot } from "@/lib/gov-agent/contracts";
import type { WorkflowMessageDecision } from "@/lib/gov-agent/runtime-ai";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Test Agent",
    description: "",
    instructions: "You are a helpful government assistant.",
    fallbackMessage: "Maaf, saya tidak dapat memproses permintaan Anda.",
    accessPolicies: [],
    documentPolicies: [
      {
        operation: "register:complaint",
        documentFields: [
          { fieldKey: "ktp_scan", label: "Scan KTP", required: true, minFiles: 1, maxFiles: 1, allowedMimeTypes: ["image/jpeg", "application/pdf"], maxBytesPerFile: 10_485_760, maxTotalBytes: 10_485_760, uploadMode: "direct" as const, adapterPolicyRef: null },
        ],
      },
    ],
    skills: [
      {
        id: "skill-1",
        name: "Cek Status",
        description: "Cek status permohonan",
        instructions: "Bantu warga mengecek status permohonan.",
        fields: [
          { id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text" as const, required: true, sortOrder: 1, validation: {} },
          { id: "f2", fieldKey: "email", label: "Email", fieldType: "email" as const, required: false, sortOrder: 2, validation: {} },
        ],
        packageRevisionId: "pkg-1",
      },
    ],
    knowledge: [],
    tools: [],
  };
}

function snapshot(overrides: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
  return {
    schemaVersion: 1,
    state: "routing",
    intent: null,
    selectedSkillId: null,
    sensitiveRefs: {},
    completedFields: [],
    pendingPrompt: null,
    confirmationId: null,
    mutationActionId: null,
    caseReference: null,
    reviewVersion: null,
    operation: null,
    ...overrides,
  };
}

function makeInput(overrides: {
  turn?: TurnInput;
  snapshot?: WorkflowSnapshot | null;
  classifyIntent?: (text: string) => Promise<{
    intent: "information" | "status" | "submit";
    selectedSkillId: string | null;
    statusLookupKind: "ticket" | "nik" | null;
    safeNextQuestion: string | null;
    operation?: string | null;
    toolRequest?: {
      name: string;
      input: Record<string, unknown>;
    } | null;
  }>;
  answerInformation?: (input: {
    query: string;
    institutionId: string;
    agentId: string;
    signal: AbortSignal;
    onCitation(citation: { sourceId: string; title: string; location: Record<string, unknown> }): void;
    onToken(delta: string): void;
  }) => Promise<{ text: string; citations: { sourceId: string; title: string; location: Record<string, unknown> }[] }>;
  vaultPut?: (fieldKey: string, value: string) => Promise<string>;
  executeReadOnlyMcpTool?: (input: {
    live: LiveGovAgent;
    qualifiedName: string;
    arguments: Record<string, unknown>;
  }) => Promise<unknown>;
  synthesizeToolAnswer?: (input: {
    userText: string;
    toolName: string;
    toolResult: unknown;
    live: LiveGovAgent;
    selectedSkillId: string | null;
    signal?: AbortSignal;
  }) => Promise<string>;
  live?: LiveGovAgent;
  interpretWorkflowMessage?: () => Promise<WorkflowMessageDecision>;
  turnAttachments?: TurnAttachment[];
  answerAttachments?: (input: {
    query: string;
    conversationId: string;
    attachments: TurnAttachment[];
    signal?: AbortSignal;
    onCitation(citation: {
      sourceId: string;
      title: string;
      location: Record<string, unknown>;
    }): void;
    onToken(delta: string): void;
  }) => Promise<{ text: string }>;
} = {}) {
  return {
    snapshot: null,
    engineSnapshot: null,
    turn: { type: "message" as const, text: "Halo", attachmentIds: [] },
    live: live(),
    conversationId: "00000000-0000-4000-8000-000000000001",
    correlationId: "corr-1",
    signal: new AbortController().signal,
    classifyIntent: overrides.classifyIntent,
    answerInformation: overrides.answerInformation,
    vaultPut: async (_fieldKey: string, _value: string) => crypto.randomUUID(),
    ...overrides,
  };
}

describe("routing + message → answering", () => {
  it("routes a greeting through the published skill instructions", async () => {
    const classifyIntent = vi.fn().mockResolvedValue({
      intent: "information",
      selectedSkillId: "skill-1",
      statusLookupKind: null,
      safeNextQuestion: null,
      directResponse:
        "Halo! Ada yang bisa saya bantu terkait layanan publik hari ini?",
    });
    const answerInformation = vi.fn();

    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Halo!", attachmentIds: [] },
      classifyIntent,
      answerInformation,
    }));

    expect(classifyIntent).toHaveBeenCalledWith("Halo!");
    expect(answerInformation).not.toHaveBeenCalled();
    expect(result.messages.map((message) => message.content)).toEqual([
      "Halo!",
      "Halo! Ada yang bisa saya bantu terkait layanan publik hari ini?",
    ]);
    expect(result.messages.at(-1)?.citations).toEqual([]);
    expect(result.audit.action).toBe("skill_direct_answer");
  });

  it("executes an AI-selected read-only MCP tool and streams its synthesized answer", async () => {
    const executeReadOnlyMcpTool = vi.fn().mockResolvedValue({
      success: true,
      data: { total_requests: 42 },
    });
    const synthesizeToolAnswer = vi.fn().mockResolvedValue(
      "Total permohonan yang tercatat adalah 42.",
    );

    const result = await runGovAgentWorkflow(makeInput({
      turn: {
        type: "message",
        text: "Berapa statistik layanan PPID?",
        attachmentIds: [],
      },
      classifyIntent: async () => ({
        intent: "information",
        selectedSkillId: "skill-1",
        statusLookupKind: null,
        safeNextQuestion: null,
        operation: null,
        toolRequest: {
          name: "ppid.get_service_statistics",
          input: {},
        },
      }),
      executeReadOnlyMcpTool,
      synthesizeToolAnswer,
    }));

    expect(executeReadOnlyMcpTool).toHaveBeenCalledWith({
      live: expect.objectContaining({ agentId: "agent-1" }),
      qualifiedName: "ppid.get_service_statistics",
      arguments: {},
    });
    expect(synthesizeToolAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "ppid.get_service_statistics",
        selectedSkillId: "skill-1",
      }),
    );
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_status",
          tool: "ppid.get_service_statistics",
          status: "started",
        }),
        expect.objectContaining({
          type: "tool_status",
          tool: "ppid.get_service_statistics",
          status: "succeeded",
        }),
        expect.objectContaining({
          type: "token",
          delta: "Total permohonan yang tercatat adalah 42.",
        }),
      ]),
    );
    expect(result.messages.at(-1)?.content).toBe(
      "Total permohonan yang tercatat adalah 42.",
    );
    expect(result.audit.action).toBe("mcp_read_answer");
  });

  it("starts the skill form for a submission even when the router also proposes a read-only tool", async () => {
    const executeReadOnlyMcpTool = vi.fn();

    const result = await runGovAgentWorkflow(makeInput({
      turn: {
        type: "message",
        text: "Saya ingin mengajukan permohonan informasi.",
        attachmentIds: [],
      },
      classifyIntent: async () => ({
        intent: "submit",
        selectedSkillId: "skill-1",
        statusLookupKind: null,
        safeNextQuestion: null,
        operation: "ppid.create_information_request",
        toolRequest: {
          name: "ppid.validate_information_request",
          input: {},
        },
      }),
      executeReadOnlyMcpTool,
    }));

    expect(executeReadOnlyMcpTool).not.toHaveBeenCalled();
    expect(result.snapshot.state).toBe("awaiting_consent");
    expect(result.snapshot.selectedSkillId).toBe("skill-1");
    expect(result.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: "user",
        content: "Saya ingin mengajukan permohonan informasi.",
      }),
      expect.objectContaining({
        role: "assistant",
        content: expect.stringContaining("Jawab lewat chat biasa"),
      }),
    ]));
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "prompt",
        prompt: expect.objectContaining({ kind: "consent" }),
      }),
    ]));
  });

  it("transitions to answering when intent is information", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Apa itu PPID?", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "information",
        selectedSkillId: null,
        statusLookupKind: null,
        safeNextQuestion: null,
      }),
      answerInformation: async (_input) => ({
        text: "PPID adalah Pejabat Pengelola Informasi dan Dokumentasi.",
        citations: [],
      }),
    }));

    expect(result.snapshot.state).toBe("routing" as string);
    expect(result.snapshot.intent).toBeNull();
    expect(result.snapshot.selectedSkillId).toBeNull();
    expect(result.snapshot.pendingPrompt).toBeNull();
    expect(result.terminal).toBe(true);
    expect(result.events.some((e) => e.type === "state" && e.state === "answering")).toBe(true);
  });

  it("returns the configured fallback when the information service fails", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Apa itu PPID?", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "information",
        selectedSkillId: null,
        statusLookupKind: null,
        safeNextQuestion: null,
      }),
      answerInformation: async () => {
        throw new Error("retrieval unavailable");
      },
    }));

    expect(result.messages.map((message) => message.content)).toEqual([
      "Apa itu PPID?",
      "Maaf, saya tidak dapat memproses permintaan Anda.",
    ]);
    expect(result.snapshot.state).toBe("routing");
    expect(result.events.some((event) => event.type === "error")).toBe(false);
    expect(result.audit.action).toBe("information_no_evidence");
  });

  it("emits state events through the boundary", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Apa itu PPID?", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "information",
        selectedSkillId: null,
        statusLookupKind: null,
        safeNextQuestion: null,
      }),
      answerInformation: async (_input) => ({
        text: "PPID adalah Pejabat Pengelola Informasi dan Dokumentasi.",
        citations: [],
      }),
    }));

    const states = result.events.filter((e) => e.type === "state");
    expect(states.length).toBeGreaterThanOrEqual(2);
    expect(states[0].state).toBe("routing" as string);
    expect(states[1].state).toBe("answering" as string);
  });
});

describe("routing + message (status with ticket) → executing_tool", () => {
  it("transitions through to executing_tool when intent is status with ticket", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Cek status tiket PPID-001", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "status",
        selectedSkillId: "skill-1",
        statusLookupKind: "ticket",
        safeNextQuestion: null,
      }),
    }));

    expect(result.snapshot.state).toBe("executing_tool");
    expect(result.events.some((e) => e.type === "state" && e.state === "executing_tool")).toBe(true);
  });
});

describe("routing + message (status with NIK) → awaiting_consent", () => {
  it("transitions to awaiting_consent when intent is status with NIK", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Cek status pakai NIK 3522010101010001", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "status",
        selectedSkillId: "skill-1",
        statusLookupKind: "nik",
        safeNextQuestion: null,
      }),
    }));

    expect(result.snapshot.state).toBe("awaiting_consent");
  });

  it("redacts NIK from events and stores in vault", async () => {
    const vaultPut = vi.fn().mockResolvedValue(crypto.randomUUID());
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "NIK saya 3522010101010001", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "status",
        selectedSkillId: "skill-1",
        statusLookupKind: "nik",
        safeNextQuestion: null,
      }),
      vaultPut,
    }));

    expect(vaultPut).toHaveBeenCalledWith("nik", "3522010101010001");
    const eventTexts = result.events.map((e) => JSON.stringify(e));
    const allDeltas = result.events
      .filter((e) => e.type === "token")
      .map((e: { delta: string }) => e.delta)
      .join("");
    expect(allDeltas).not.toContain("3522010101010001");
  });
});

describe("routing + message (submit) → awaiting_consent", () => {
  it("transitions to awaiting_consent when intent is submit", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Saya mau mengajukan permohonan informasi", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "submit",
        selectedSkillId: "skill-1",
        statusLookupKind: null,
        safeNextQuestion: null,
      }),
    }));

    expect(result.snapshot.state).toBe("awaiting_consent");
  });

  it("includes a consent prompt event", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Saya mau mengajukan", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "submit",
        selectedSkillId: "skill-1",
        statusLookupKind: null,
        safeNextQuestion: null,
      }),
    }));

    const prompts = result.events.filter((e) => e.type === "prompt");
    expect(prompts.length).toBeGreaterThanOrEqual(1);
    const consentPrompt = prompts.find((p: { prompt: { kind: string } }) => p.prompt.kind === "consent");
    expect(consentPrompt).toBeDefined();
  });
});

describe("awaiting_consent + consent-accepted → collecting_fields", () => {
  it("transitions to collecting_fields when consent is accepted", async () => {
    const consentId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_consent",
        intent: "submit",
        selectedSkillId: "skill-1",
        pendingPrompt: { kind: "consent", consentId, purpose: "Kumpulkan data", fields: ["nik", "email"] },
      }),
      turn: { type: "consent", consentId, accepted: true },
    }));

    expect(result.snapshot.state).toBe("collecting_fields");
    expect(result.snapshot.completedFields).toEqual([]);
  });

  it("generates a server-side consentId stored in snapshot", async () => {
    const promptResult = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Saya mau mengajukan", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "submit",
        selectedSkillId: "skill-1",
        statusLookupKind: null,
        safeNextQuestion: null,
      }),
    }));

    const prompts = promptResult.events.filter((e) => e.type === "prompt");
    const consentPrompt = prompts.find((p: { prompt: { kind: string } }) => p.prompt.kind === "consent");
    expect(consentPrompt).toBeDefined();
    const consentId = (consentPrompt as { prompt: { consentId: string } }).prompt.consentId;
    expect(consentId).toBeDefined();
    expect(consentId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(promptResult.snapshot.pendingPrompt).toBeDefined();
    expect((promptResult.snapshot.pendingPrompt as { kind: string; consentId: string }).kind).toBe("consent");
    expect((promptResult.snapshot.pendingPrompt as { kind: string; consentId: string }).consentId).toBe(consentId);
  });
});

describe("awaiting_consent + consent-refused → completed", () => {
  it("transitions to completed when consent is refused", async () => {
    const consentId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_consent",
        intent: "submit",
        selectedSkillId: "skill-1",
        pendingPrompt: { kind: "consent", consentId, purpose: "Kumpulkan data", fields: ["nik"] },
      }),
      turn: { type: "consent", consentId, accepted: false },
    }));

    expect(result.snapshot.state).toBe("completed");
    expect(result.terminal).toBe(true);
  });
});

describe("collecting_fields + field (incomplete) → collecting_fields", () => {
  it("stays in collecting_fields when not all required fields are complete", async () => {
    const multiRequired: LiveGovAgent = {
      ...live(),
      skills: [{
        ...live().skills[0],
        fields: [
          { id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text" as const, required: true, sortOrder: 1, validation: {} },
          { id: "f2", fieldKey: "email", label: "Email", fieldType: "email" as const, required: true, sortOrder: 2, validation: {} },
        ],
      }],
    };
    const vaultPut = vi.fn().mockResolvedValue(crypto.randomUUID());
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
        sensitiveRefs: {},
        completedFields: [],
      }),
      turn: { type: "field", fieldKey: "nik", value: "3522010101010001" },
      vaultPut,
      live: multiRequired,
    }));

    expect(result.snapshot.state).toBe("collecting_fields");
    expect(result.snapshot.completedFields).toContain("nik");
    expect(result.snapshot.completedFields).not.toContain("email");
  });
});

describe("collecting_fields + field (complete) → awaiting_review", () => {
  it("transitions to awaiting_review when all required fields are complete", async () => {
    const vaultPut = vi.fn().mockResolvedValue(crypto.randomUUID());
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
        sensitiveRefs: {},
        completedFields: [],
      }),
      turn: { type: "field", fieldKey: "nik", value: "3522010101010001" },
      vaultPut,
    }));

    expect(result.snapshot.state).toBe("awaiting_review");
    expect(vaultPut).toHaveBeenCalledWith("nik", "3522010101010001");
    expect(result.snapshot.sensitiveRefs["nik"]).toBeDefined();
    const reviewPrompt = result.events.find(
      (e) => e.type === "prompt" && (e as { prompt: { kind: string } }).prompt.kind === "review",
    );
    expect(reviewPrompt).toBeDefined();
  });

  it("masks NIK as ************ plus final 4 digits", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: [],
      }),
      turn: { type: "field", fieldKey: "nik", value: "3522010101010001" },
      vaultPut: async () => crypto.randomUUID(),
    }));

    const reviewPrompt = result.events.find(
      (e) => e.type === "prompt" && (e as { prompt: { kind: string } }).prompt.kind === "review",
    ) as { prompt: { fields: Array<{ fieldKey: string; maskedValue: string }> } };
    const nikField = reviewPrompt.prompt.fields.find((f) => f.fieldKey === "nik");
    expect(nikField!.maskedValue).toBe("************0001");
  });

  it("masks email as first char plus masked local/domain", async () => {
    const vaultPut = vi.fn().mockResolvedValue(crypto.randomUUID());
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: ["nik"],
      }),
      turn: { type: "field", fieldKey: "email", value: "user@domain.go.id" },
      vaultPut,
    }));

    const reviewPrompt = result.events.find(
      (e) => e.type === "prompt" && (e as { prompt: { kind: string } }).prompt.kind === "review",
    ) as { prompt: { fields: Array<{ fieldKey: string; maskedValue: string }> } };
    const emailField = reviewPrompt.prompt.fields.find((f) => f.fieldKey === "email")!;
    expect(emailField.maskedValue).toBe("u***@***ain.go.id");
  });
});

describe("awaiting_review + review-edit → collecting_fields", () => {
  it("returns to collecting_fields when review requests edit", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_review",
        intent: "submit",
        selectedSkillId: "skill-1",
        sensitiveRefs: { nik: crypto.randomUUID() },
        completedFields: ["nik"],
      }),
      turn: { type: "review", accepted: false, editField: "nik" },
    }));

    expect(result.snapshot.state).toBe("collecting_fields");
    expect(result.snapshot.completedFields).not.toContain("nik");
  });
});

describe("awaiting_review + review-accepted → awaiting_confirmation", () => {
  it("transitions to awaiting_confirmation when review is accepted", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_review",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: ["nik", "email"],
      }),
      turn: { type: "review", accepted: true },
    }));

    expect(result.snapshot.state).toBe("awaiting_confirmation");
    expect(result.snapshot.confirmationId).toBeDefined();
    const confirmationPrompt = result.events.find(
      (e) => e.type === "prompt" && (e as { prompt: { kind: string } }).prompt.kind === "confirmation",
    );
    expect(confirmationPrompt).toBeDefined();
  });
});

describe("awaiting_confirmation + confirmation-refused → completed", () => {
  it("transitions to completed when confirmation is refused", async () => {
    const confirmationId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_confirmation",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: ["nik"],
        confirmationId,
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 1,
          summary: "Kirim permohonan?",
        },
      }),
      turn: { type: "confirmation", confirmationId, accepted: false },
    }));

    expect(result.snapshot.state).toBe("completed");
    expect(result.terminal).toBe(true);
  });
});

describe("awaiting_confirmation + confirmation-accepted → executing_tool", () => {
  it("transitions to executing_tool when confirmation is accepted", async () => {
    const confirmationId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_confirmation",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: ["nik"],
        confirmationId,
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 1,
          summary: "Kirim permohonan?",
        },
      }),
      turn: { type: "confirmation", confirmationId, accepted: true },
    }));

    expect(result.snapshot.state).toBe("executing_tool");
  });
});

describe("executing_tool rejects browser mutation messages", () => {
  it("rejects any message in executing_tool state", async () => {
    const mutationActionId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "executing_tool",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: ["nik"],
        mutationActionId,
      }),
      turn: { type: "message", text: "__mutation_success__", attachmentIds: [] },
    }));

    expect(result.snapshot.state).toBe("executing_tool");
    expect(result.mutationOutcome).toBe("none");
    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
  });

  it("rejects mutation_unknown message in executing_tool state", async () => {
    const mutationActionId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "executing_tool",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: ["nik"],
        mutationActionId,
      }),
      turn: { type: "message", text: "__mutation_unknown__", attachmentIds: [] },
    }));

    expect(result.snapshot.state).toBe("executing_tool");
    expect(result.mutationOutcome).toBe("none");
    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
  });
});

describe("status and submit paths never call answerInformation", () => {
  it.each(["status", "submit"] as const)(
    "%s path never calls the LightRAG information boundary",
    async (intent) => {
      const answerInformation = vi.fn();
      await runGovAgentWorkflow(makeInput({
        classifyIntent: async () => ({
          intent,
          selectedSkillId: intent === "submit" ? "skill-1" : null,
          statusLookupKind: intent === "status" ? "ticket" : null,
          safeNextQuestion: null,
        }),
        answerInformation,
      }));
      expect(answerInformation).not.toHaveBeenCalled();
    },
  );
});

describe("invalid transitions", () => {
  it("emits INVALID_REQUEST error for message input while awaiting_consent", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({ state: "awaiting_consent" }),
      turn: { type: "message", text: "Halo", attachmentIds: [] },
      classifyIntent: async () => ({
        intent: "information",
        selectedSkillId: null,
        statusLookupKind: null,
        safeNextQuestion: null,
      }),
      answerInformation: async (_input) => ({
        text: "Tidak valid.",
        citations: [],
      }),
    }));

    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
    expect(result.terminal).toBe(true);
  });

  it("emits INVALID_REQUEST for field input while awaiting_consent", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({ state: "awaiting_consent" }),
      turn: { type: "field", fieldKey: "nik", value: "3522010101010001" },
    }));

    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
  });

  it("rejects consent with wrong consentId", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_consent",
        pendingPrompt: {
          kind: "consent",
          consentId: "00000000-0000-4000-8000-000000000001",
          purpose: "test",
          fields: ["nik"],
        },
      }),
      turn: {
        type: "consent",
        consentId: "00000000-0000-4000-8000-000000000002",
        accepted: true,
      },
    }));

    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
  });
});

describe("snapshot resume", () => {
  it("resumes from a saved snapshot and continues the workflow", async () => {
    const savedSnapshot = snapshot({
      state: "collecting_fields",
      intent: "submit",
      selectedSkillId: "skill-1",
      sensitiveRefs: { nik: crypto.randomUUID() },
      completedFields: ["nik"],
    });

    const result = await runGovAgentWorkflow(makeInput({
      snapshot: savedSnapshot,
      turn: { type: "field", fieldKey: "email", value: "user@domain.go.id" },
      vaultPut: async () => crypto.randomUUID(),
    }));

    expect(result.snapshot.state).toBe("awaiting_review");
    expect(result.snapshot.completedFields).toContain("nik");
    expect(result.snapshot.completedFields).toContain("email");
  });

  it("resumes from awaiting_review snapshot", async () => {
    const nikRef = crypto.randomUUID();
    const savedSnapshot = snapshot({
      state: "awaiting_review",
      intent: "submit",
      selectedSkillId: "skill-1",
      sensitiveRefs: { nik: nikRef },
      completedFields: ["nik", "email"],
    });

    const result = await runGovAgentWorkflow(makeInput({
      snapshot: savedSnapshot,
      turn: { type: "review", accepted: true },
    }));

    expect(result.snapshot.state).toBe("awaiting_confirmation");
    expect(result.snapshot.sensitiveRefs["nik"]).toBe(nikRef);
  });
});

describe("raw NIK never reaches events or snapshots", () => {
  it("does not contain raw NIK in any event delta or snapshot value", async () => {
    const vaultPut = vi.fn().mockResolvedValue(crypto.randomUUID());
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "field", fieldKey: "nik", value: "3522010101010001" },
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: [],
      }),
      vaultPut,
    }));

    const eventDeltas = result.events
      .filter((e) => e.type === "token")
      .map((e: { delta: string }) => e.delta)
      .join("");
    expect(eventDeltas).not.toContain("3522010101010001");

    const eventStrings = result.events.map((e) => JSON.stringify(e));
    for (const s of eventStrings) {
      expect(s).not.toContain("3522010101010001");
    }

    const snapshotStr = JSON.stringify(result.snapshot);
    expect(snapshotStr).not.toContain("3522010101010001");
    expect(result.snapshot.sensitiveRefs["nik"]).toBeDefined();
    expect(result.snapshot.sensitiveRefs["nik"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});

const informationDecision = async () => ({
  intent: "information" as const,
  selectedSkillId: null,
  statusLookupKind: null,
  safeNextQuestion: null,
});

const citedAnswer = async ({
  onCitation,
  onToken,
}: {
  onCitation(c: { sourceId: string; title: string; location: Record<string, unknown> }): void;
  onToken(d: string): void;
}) => {
  const citation = { sourceId: crypto.randomUUID(), title: "Syarat KTP", location: { page: 2 } };
  onCitation(citation);
  onToken("Bayar melalui kanal resmi.");
  return { text: "Bayar melalui kanal resmi.", citations: [citation] };
};

function noEvidenceInput() {
  return makeInput({
      turn: { type: "message", text: "Informasi tidak ada", attachmentIds: [] },
    classifyIntent: informationDecision,
    answerInformation: async ({ onToken }: { onToken(d: string): void }) => {
      onToken("Maaf, saya tidak dapat memproses permintaan Anda.");
      return { text: "", citations: [] };
    },
  });
}

describe("re-entrant information workflow", () => {
  it("returns to routing after a cited information answer", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({ state: "routing" }),
      turn: { type: "message", text: "Apa syarat KTP?", attachmentIds: [] },
      classifyIntent: informationDecision,
      answerInformation: async ({ onCitation, onToken }) => {
        const citation = { sourceId: crypto.randomUUID(), title: "Syarat KTP", location: { page: 2 } };
        onCitation(citation);
        onToken("Bawa KK.");
        return { text: "Bawa KK.", citations: [citation] };
      },
    }));
    expect(result.snapshot).toMatchObject({
      state: "routing", intent: null, selectedSkillId: null, pendingPrompt: null,
    });
    expect(result.terminal).toBe(true);
  });

  it("accepts the next message after an information fallback", async () => {
    const first = await runGovAgentWorkflow(noEvidenceInput());
    expect(first.snapshot.state).toBe("routing");
    const second = await runGovAgentWorkflow(makeInput({
      snapshot: first.snapshot,
      turn: { type: "message", text: "Bagaimana membayar PBB?", attachmentIds: [] },
      classifyIntent: informationDecision,
      answerInformation: citedAnswer,
    }));
    expect(second.messages.at(-1)?.content).toBe("Bayar melalui kanal resmi.");
  });

  it("accepts the next message after a cited information answer", async () => {
    const first = await runGovAgentWorkflow(makeInput({
      turn: { type: "message", text: "Apa syarat KTP?", attachmentIds: [] },
      classifyIntent: informationDecision,
      answerInformation: citedAnswer,
    }));
    expect(first.snapshot.state).toBe("routing");
    const second = await runGovAgentWorkflow(makeInput({
      snapshot: first.snapshot,
      turn: { type: "message", text: "Bagaimana membayar PBB?", attachmentIds: [] },
      classifyIntent: informationDecision,
      answerInformation: citedAnswer,
    }));
    expect(second.snapshot.state).toBe("routing");
  });
});

describe("chat-only skill workflow", () => {
  it("accepts consent through the ordinary message turn", async () => {
    const consentId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_consent",
        intent: "submit",
        selectedSkillId: "skill-1",
        pendingPrompt: {
          kind: "consent",
          consentId,
          purpose: "Kumpulkan data",
          fields: ["nik"],
        },
      }),
      turn: { type: "message", text: "Setuju", attachmentIds: [] },
    }));

    expect(result.snapshot.state).toBe("collecting_fields");
    expect(result.messages.at(-1)?.content).toContain("lewat chat biasa");
  });

  it("accepts a natural-language review approval through the ordinary message turn", async () => {
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "awaiting_review",
        intent: "submit",
        selectedSkillId: "skill-1",
        completedFields: ["nik"],
        pendingPrompt: {
          kind: "review",
          operation: "register:complaint",
          reviewVersion: 0,
          fields: [],
          attachments: [],
        },
      }),
      turn: { type: "message", text: "data sudah benar", attachmentIds: [] },
      interpretWorkflowMessage: async () => ({
        decision: "unclear",
        editField: null,
        values: [],
      }),
    }));

    expect(result.snapshot.state).toBe("awaiting_confirmation");
  });

  it("extracts multiple skill fields from one ordinary chat message", async () => {
    const formLive: LiveGovAgent = {
      ...live(),
      skills: [{
        ...live().skills[0],
        fields: [
          { id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text", required: true, sortOrder: 1, validation: { pattern: "^\\d{16}$" } },
          { id: "f2", fieldKey: "email", label: "Email", fieldType: "email", required: true, sortOrder: 2, validation: {} },
        ],
      }],
    };
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
      }),
      turn: {
        type: "message",
        text: "NIK 3522010101010001 dan email saya warga@example.go.id",
        attachmentIds: [],
      },
      live: formLive,
      interpretWorkflowMessage: async () => ({
        decision: "provide",
        editField: null,
        values: [
          { fieldKey: "nik", value: "3522010101010001" },
          { fieldKey: "email", value: "warga@example.go.id" },
        ],
      }),
    }));

    expect(result.snapshot.state).toBe("awaiting_review");
    expect(result.snapshot.completedFields).toEqual(
      expect.arrayContaining(["nik", "email"]),
    );
    expect(JSON.stringify(result.snapshot)).not.toContain("3522010101010001");
  });

  it("collects multiple labeled non-sensitive fields from ordinary chat without model values", async () => {
    const formLive: LiveGovAgent = {
      ...live(),
      documentPolicies: [],
      skills: [{
        ...live().skills[0],
        fields: [
          { id: "f1", fieldKey: "nama_lengkap", label: "Nama Lengkap", fieldType: "text", required: true, sortOrder: 1, validation: {} },
          { id: "f2", fieldKey: "alamat", label: "Alamat", fieldType: "text", required: true, sortOrder: 2, validation: {} },
        ],
      }],
    };
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
      }),
      turn: {
        type: "message",
        text: "Nama Lengkap: Warga E2E; Alamat: Jalan E2E 1 Bojonegoro",
        attachmentIds: [],
      },
      live: formLive,
      interpretWorkflowMessage: async () => ({
        decision: "provide",
        editField: null,
        values: [],
      }),
    }));

    expect(result.snapshot.state).toBe("awaiting_review");
    expect(result.snapshot.completedFields).toEqual(
      expect.arrayContaining(["nama_lengkap", "alamat"]),
    );
  });

  it("honors a submission decision even when the turn has an attachment", async () => {
    const attachment: TurnAttachment = {
      id: crypto.randomUUID(),
      state: "ready",
      displayName: "surat.pdf",
      detectedMime: "application/pdf",
      byteSize: 512,
      checksum: "a".repeat(64),
    };
    const answerInformation = vi.fn();
    const answerAttachments = vi.fn(async ({ onCitation, onToken }) => {
      onCitation({
        sourceId: attachment.id,
        title: "Dokumen Anda: surat.pdf",
        location: {},
      });
      onToken("Dokumen ini berisi jadwal layanan.");
      return { text: "Dokumen ini berisi jadwal layanan." };
    });
    const result = await runGovAgentWorkflow(makeInput({
      turn: {
        type: "message",
        text: "Apa isi dokumen ini?",
        attachmentIds: [attachment.id],
      },
      turnAttachments: [attachment],
      classifyIntent: async () => ({
        intent: "submit",
        selectedSkillId: "skill-1",
        statusLookupKind: null,
        safeNextQuestion: null,
        operation: "register:complaint",
        toolRequest: null,
      }),
      answerInformation,
      answerAttachments,
    }));

    expect(answerAttachments).not.toHaveBeenCalled();
    expect(answerInformation).not.toHaveBeenCalled();
    expect(result.snapshot.state).toBe("awaiting_consent");
    expect(result.snapshot.selectedSkillId).toBe("skill-1");
    expect(result.messages.at(-1)?.content).toContain("setuju");
  });

  it("binds an eligible attachment to a required MCP document field", async () => {
    const attachment: TurnAttachment = {
      id: crypto.randomUUID(),
      state: "ready",
      displayName: "ktp.pdf",
      detectedMime: "application/pdf",
      byteSize: 512,
      checksum: "b".repeat(64),
    };
    const formLive: LiveGovAgent = {
      ...live(),
      tools: [{
        id: "tool-1",
        ownerScope: "institution",
        connectionId: "connection-1",
        name: "register:complaint",
        runtimeName: "bojonegoro/register:complaint",
        description: "Submit complaint",
        inputSchema: {
          type: "object",
          properties: { nik: { type: "string" }, ktp_scan: { type: "object" } },
        },
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: live().documentPolicies,
        available: true,
        unavailableReason: null,
      }],
    };
    const result = await runGovAgentWorkflow(makeInput({
      snapshot: snapshot({
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
        operation: "bojonegoro/register:complaint",
        completedFields: ["nik"],
        sensitiveRefs: { nik: crypto.randomUUID() },
      }),
      turn: {
        type: "message",
        text: "Gunakan KTP terlampir",
        attachmentIds: [attachment.id],
      },
      turnAttachments: [attachment],
      live: formLive,
      interpretWorkflowMessage: async () => ({
        decision: "provide",
        editField: null,
        values: [],
      }),
    }));

    expect(result.snapshot.state).toBe("awaiting_review");
    expect(result.snapshot.attachmentRefs).toEqual([
      expect.objectContaining({
        attachmentId: attachment.id,
        fieldKey: "ktp_scan",
        purpose: "form",
      }),
    ]);
  });
});
