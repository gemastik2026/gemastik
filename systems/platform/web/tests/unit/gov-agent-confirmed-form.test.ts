import { describe, expect, it, vi } from "vitest";
import { runGovAgentWorkflow } from "@/lib/gov-agent/workflow";
import type { PublishedGovAgent } from "@/lib/gov-agent/published-agent";
import type { TurnInput, WorkflowSnapshot, PromptDescriptor } from "@/lib/gov-agent/contracts";

function published(overrides?: Partial<PublishedGovAgent>): PublishedGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    versionId: "ver-1",
    name: "Test Agent",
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
        name: "Buat Permohonan",
        description: "Membuat permohonan informasi",
        instructions: "Bantu warga membuat permohonan informasi.",
        fields: [
          { id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text" as const, required: true, sortOrder: 1, validation: {} },
        ],
        sourceScopes: [],
        tools: [
          {
            id: "tool-1",
            name: "ppid_create_request",
            mutation: true,
            requiresConfirmation: true,
            connection: {
              id: "conn-1",
              institutionId: "inst-1",
              endpoint: "https://api.example.com",
              referenceAdapter: true,
              authType: "bearer_token",
              encryptedCredential: null,
              credentialIv: null,
              credentialTag: null,
            },
          },
        ],
      },
    ],
    ...overrides,
  };
}

function snapshot(overrides: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
  return {
    schemaVersion: 1,
    state: "awaiting_confirmation",
    intent: "submit",
    selectedSkillId: "skill-1",
    sensitiveRefs: { nik: crypto.randomUUID() },
    completedFields: ["nik"],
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
  confirmAndDispatch?: (input: {
    conversationId: string;
    published: PublishedGovAgent;
    snapshot: WorkflowSnapshot;
    operation: string;
    reviewVersion: number;
  }) => Promise<{ outcome: "submitted" | "handoff"; message: string; mutationActionId: string | null }>;
  published?: PublishedGovAgent;
} = {}) {
  return {
    snapshot: snapshot({ confirmationId: overrides.turn?.type === "confirmation" ? (overrides.turn as any).confirmationId : undefined }),
    engineSnapshot: null,
    turn: overrides.turn ?? { type: "confirmation" as const, confirmationId: crypto.randomUUID(), accepted: true },
    published: published(),
    conversationId: "00000000-0000-4000-8000-000000000001",
    correlationId: "corr-1",
    signal: new AbortController().signal,
    confirmAndDispatch: async () => ({ outcome: "submitted" as const, message: "Permohonan berhasil dikirim.", mutationActionId: crypto.randomUUID() }),
    ...overrides,
  };
}

describe("confirmed form workflow - operation and reviewVersion in prompts", () => {
  it("includes operation and reviewVersion in the review prompt", async () => {
    const vaultPut = vi.fn().mockResolvedValue(crypto.randomUUID());
    const result = await runGovAgentWorkflow({
      snapshot: {
        schemaVersion: 1,
        state: "collecting_fields",
        intent: "submit",
        selectedSkillId: "skill-1",
        sensitiveRefs: {},
        completedFields: [],
        pendingPrompt: null,
        confirmationId: null,
        mutationActionId: null,
        caseReference: null,
        reviewVersion: null,
        operation: null,
      },
      engineSnapshot: null,
      turn: { type: "field", fieldKey: "nik", value: "3522010101010001" },
      published: published(),
      conversationId: "00000000-0000-4000-8000-000000000001",
      correlationId: "corr-1",
      signal: new AbortController().signal,
      vaultPut,
    });

    const reviewPrompt = result.events.find(
      (e) => e.type === "prompt" && (e as any).prompt.kind === "review",
    ) as any;
    expect(reviewPrompt).toBeDefined();
    expect(reviewPrompt.prompt.operation).toBe("register:complaint");
    expect(typeof reviewPrompt.prompt.reviewVersion).toBe("number");
  });

  it("includes operation and reviewVersion in the confirmation prompt", async () => {
    const result = await runGovAgentWorkflow({
      snapshot: {
        schemaVersion: 1,
        state: "awaiting_review",
        intent: "submit",
        selectedSkillId: "skill-1",
        sensitiveRefs: { nik: crypto.randomUUID() },
        completedFields: ["nik"],
        pendingPrompt: null,
        confirmationId: null,
        mutationActionId: null,
        caseReference: null,
        reviewVersion: 1,
        operation: "register:complaint",
      },
      engineSnapshot: null,
      turn: { type: "review", accepted: true },
      published: published(),
      conversationId: "00000000-0000-4000-8000-000000000001",
      correlationId: "corr-1",
      signal: new AbortController().signal,
    });

    const confirmationPrompt = result.events.find(
      (e) => e.type === "prompt" && (e as any).prompt.kind === "confirmation",
    ) as any;
    expect(confirmationPrompt).toBeDefined();
    expect(confirmationPrompt.prompt.operation).toBe("register:complaint");
    expect(confirmationPrompt.prompt.reviewVersion).toBe(1);
  });
});

describe("confirmed form workflow - inline dispatch", () => {
  it("calls confirmAndDispatch when confirmation is accepted with operation and reviewVersion", async () => {
    const confirmAndDispatch = vi.fn().mockResolvedValue({
      outcome: "submitted" as const,
      message: "Permohonan berhasil dikirim.",
      mutationActionId: crypto.randomUUID(),
    });

    const confirmationId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId, accepted: true },
      snapshot: snapshot({
        confirmationId,
        reviewVersion: 2,
        operation: "register:complaint",
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 2,
          summary: "Konfirmasi pengajuan Buat Permohonan?",
        },
      }),
      confirmAndDispatch: confirmAndDispatch as any,
    }));

    expect(confirmAndDispatch).toHaveBeenCalledTimes(1);
    const callArg = confirmAndDispatch.mock.calls[0][0];
    expect(callArg.operation).toBe("register:complaint");
    expect(callArg.reviewVersion).toBe(2);
    expect(callArg.conversationId).toBeTruthy();
  });

  it("transitions to completed when dispatch outcome is submitted", async () => {
    const confirmationId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId, accepted: true },
      snapshot: snapshot({
        confirmationId,
        reviewVersion: 1,
        operation: "register:complaint",
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 1,
          summary: "Konfirmasi pengajuan?",
        },
      }),
      confirmAndDispatch: async () => ({
        outcome: "submitted" as const,
        message: "Permohonan berhasil dikirim.",
        mutationActionId: crypto.randomUUID(),
      }),
    }));

    expect(result.snapshot.state).toBe("completed");
    expect(result.terminal).toBe(true);
    expect(result.mutationOutcome).toBe("known");
    expect(result.events.some((e) => e.type === "state" && e.state === "completed")).toBe(true);
  });

  it("transitions to handoff when dispatch outcome is handoff", async () => {
    const confirmationId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId, accepted: true },
      snapshot: snapshot({
        confirmationId,
        reviewVersion: 1,
        operation: "register:complaint",
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 1,
          summary: "Konfirmasi pengajuan?",
        },
      }),
      confirmAndDispatch: async () => ({
        outcome: "handoff" as const,
        message: "Status mutasi tidak diketahui. Dialihkan ke petugas.",
        mutationActionId: crypto.randomUUID(),
      }),
    }));

    expect(result.snapshot.state).toBe("handoff");
    expect(result.terminal).toBe(true);
    expect(result.mutationOutcome).toBe("unknown");
    const handoffPrompt = result.events.find(
      (e) => e.type === "prompt" && (e as any).prompt.kind === "handoff",
    ) as any;
    expect(handoffPrompt).toBeDefined();
    expect(handoffPrompt.prompt.reason).toContain("tidak diketahui");
  });

  it("stores reviewVersion and operation in snapshot after confirmation dispatch", async () => {
    const confirmationId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId, accepted: true },
      snapshot: snapshot({
        confirmationId,
        reviewVersion: 3,
        operation: "register:complaint",
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 3,
          summary: "Konfirmasi?",
        },
      }),
      confirmAndDispatch: async () => ({
        outcome: "submitted" as const,
        message: "Berhasil.",
        mutationActionId: crypto.randomUUID(),
      }),
    }));

    expect(result.snapshot.reviewVersion).toBe(3);
    expect(result.snapshot.operation).toBe("register:complaint");
  });

  it("generates mutationActionId when dispatch outcome is submitted", async () => {
    const confirmationId = crypto.randomUUID();
    const mutationActionId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId, accepted: true },
      snapshot: snapshot({
        confirmationId,
        reviewVersion: 1,
        operation: "register:complaint",
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 1,
          summary: "Konfirmasi?",
        },
      }),
      confirmAndDispatch: async () => ({
        outcome: "submitted" as const,
        message: "Berhasil.",
        mutationActionId,
      }),
    }));

    expect(result.snapshot.mutationActionId).toBe(mutationActionId);
  });

  it("generates mutationActionId when dispatch outcome is handoff", async () => {
    const confirmationId = crypto.randomUUID();
    const mutationActionId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId, accepted: true },
      snapshot: snapshot({
        confirmationId,
        reviewVersion: 1,
        operation: "register:complaint",
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 1,
          summary: "Konfirmasi?",
        },
      }),
      confirmAndDispatch: async () => ({
        outcome: "handoff" as const,
        message: "Gagal.",
        mutationActionId,
      }),
    }));

    expect(result.snapshot.mutationActionId).toBe(mutationActionId);
  });
});

describe("executing_tool rejects browser mutation messages", () => {
  it("rejects __mutation_success__ message from browser", async () => {
    const result = await runGovAgentWorkflow({
      snapshot: {
        schemaVersion: 1,
        state: "executing_tool",
        intent: "submit",
        selectedSkillId: "skill-1",
        sensitiveRefs: { nik: crypto.randomUUID() },
        completedFields: ["nik"],
        pendingPrompt: null,
        confirmationId: null,
        mutationActionId: crypto.randomUUID(),
        caseReference: null,
        reviewVersion: null,
        operation: null,
      },
      engineSnapshot: null,
      turn: { type: "message", text: "__mutation_success__", attachmentIds: [] },
      published: published(),
      conversationId: "00000000-0000-4000-8000-000000000001",
      correlationId: "corr-1",
      signal: new AbortController().signal,
    });

    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
    expect(result.mutationOutcome).toBe("none");
  });

  it("rejects __mutation_unknown__ message from browser", async () => {
    const result = await runGovAgentWorkflow({
      snapshot: {
        schemaVersion: 1,
        state: "executing_tool",
        intent: "submit",
        selectedSkillId: "skill-1",
        sensitiveRefs: { nik: crypto.randomUUID() },
        completedFields: ["nik"],
        pendingPrompt: null,
        confirmationId: null,
        mutationActionId: crypto.randomUUID(),
        caseReference: null,
        reviewVersion: null,
        operation: null,
      },
      engineSnapshot: null,
      turn: { type: "message", text: "__mutation_unknown__", attachmentIds: [] },
      published: published(),
      conversationId: "00000000-0000-4000-8000-000000000001",
      correlationId: "corr-1",
      signal: new AbortController().signal,
    });

    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
    expect(result.mutationOutcome).toBe("none");
  });
});

describe("confirmed form workflow - confirmation refused does not call dispatch", () => {
  it("does not call confirmAndDispatch when confirmation is refused", async () => {
    const confirmAndDispatch = vi.fn();
    const confirmationId = crypto.randomUUID();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId, accepted: false },
      snapshot: snapshot({
        confirmationId,
        reviewVersion: 1,
        operation: "register:complaint",
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "register:complaint",
          reviewVersion: 1,
          summary: "Konfirmasi?",
        },
      }),
      confirmAndDispatch: confirmAndDispatch as any,
    }));

    expect(confirmAndDispatch).not.toHaveBeenCalled();
    expect(result.snapshot.state).toBe("completed");
  });
});

describe("confirmed form workflow - confirmation_id_mismatch", () => {
  it("does not call confirmAndDispatch when confirmationId mismatches", async () => {
    const confirmAndDispatch = vi.fn();
    const result = await runGovAgentWorkflow(makeInput({
      turn: { type: "confirmation", confirmationId: crypto.randomUUID(), accepted: true },
      snapshot: snapshot({
        confirmationId: crypto.randomUUID(),
        reviewVersion: 1,
        operation: "register:complaint",
      }),
      confirmAndDispatch: confirmAndDispatch as any,
    }));

    expect(confirmAndDispatch).not.toHaveBeenCalled();
    expect(result.events.some((e) => e.type === "error" && e.code === "INVALID_REQUEST")).toBe(true);
  });
});

describe("confirmed form workflow - snapshot schema", () => {
  it("workflow snapshot schema accepts reviewVersion and operation fields", async () => {
    const { workflowSnapshotSchema } = await import("@/lib/gov-agent/contracts");
    const parsed = workflowSnapshotSchema.safeParse({
      schemaVersion: 1,
      state: "completed",
      intent: "submit",
      selectedSkillId: null,
      sensitiveRefs: {},
      completedFields: [],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      reviewVersion: 1,
      operation: "register:complaint",
    });
    expect(parsed.success).toBe(true);
  });

  it("reviewVersion and operation can be null in snapshot", async () => {
    const { workflowSnapshotSchema } = await import("@/lib/gov-agent/contracts");
    const parsed = workflowSnapshotSchema.safeParse({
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
    });
    expect(parsed.success).toBe(true);
  });
});
