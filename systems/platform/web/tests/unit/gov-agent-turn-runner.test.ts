import { describe, expect, it, vi } from "vitest";
import {
  MaxTurnsExceededError,
  type Model,
  type ModelRequest,
  type ModelResponse,
  type ResponseStreamEvent,
} from "@openai/agents";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key-12345678901234567890",
    SUPABASE_SECRET_KEY: "test-secret-key-12345678901234567890",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OLLAMA_MODEL: "llama3.2",
  }),
}));

import { runGovAgentTurn, type TurnBoundary } from "@/lib/gov-agent/turn-runner";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import { ScriptedModel } from "@/lib/gov-agent/scripted-model";
import {
  EVALUATION_MAX_TURNS_EXCEEDED,
  filterLiveConfigForEvaluation,
  runEphemeralGovAgentCase,
} from "@/lib/gov-agent/evaluation";
import type { GateState, StreamEvent, TurnInput } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

class MaxTurnsModel extends ScriptedModel {
  override async getResponse(): Promise<ModelResponse> {
    throw new MaxTurnsExceededError("Max turns (10) exceeded");
  }
}

class StreamedFallbackModel implements Model {
  readonly name = "streamed-fallback";

  async getResponse(_request: ModelRequest): Promise<ModelResponse> {
    return {
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      output: [{
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Maaf, tidak paham." }],
      }],
    } as unknown as ModelResponse;
  }

  async *getStreamedResponse(_request: ModelRequest): AsyncIterable<ResponseStreamEvent> {
    yield { type: "output_text_delta", delta: "Maaf, tidak paham." } as unknown as ResponseStreamEvent;
    yield {
      type: "response_done",
      response: {
        id: "streamed-fallback-1",
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        output: [{
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Maaf, tidak paham." }],
        }],
      },
    } as unknown as ResponseStreamEvent;
  }
}

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1", agentId: "a1", agentLockVersion: 1,
    name: "Agen PPID", description: "", instructions: "", fallbackMessage: "Maaf, tidak paham.",
    accessPolicies: [], documentPolicies: [],
    skills: [
      {
        id: "s1", name: "Permohonan", description: "Ajukan", instructions: "",
        fields: [
          {
            id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text",
            required: true, sortOrder: 1, validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
        ],
        packageRevisionId: "r1",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "t1", ownerScope: "institution", connectionId: "c1",
        name: "Submit", runtimeName: "ppid_submit_request", description: "",
        inputSchema: { type: "object", properties: { nik: { type: "string" } }, required: ["nik"] },
        mutation: true, requiresConfirmation: true, accessPolicy: null,
        documentPolicies: [], available: true, unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
  };
}

function deps(script: ConstructorParameters<typeof ScriptedModel>[0]) {
  return {
    model: new ScriptedModel(script),
    dispatch: async () => ({ outcome: "submitted" as const, message: "Terkirim. Nomor: T-1" }),
    answerInformation: async () => ({ text: "Jawaban resmi.", citations: [] }),
    listLinkedFormAttachments: async () => [] as Array<{ attachmentId: string; fieldKey: string }>,
    listPreparedAttachments: async () => [],
    lockAttachmentReview: async () => {},
    invalidateAttachmentReview: async () => {},
    readAttachments: async () => ({ text: "", citations: [] }),
    prepareAttachments: async () => "OK",
    loadHistory: async () => [] as Array<{ id: string; role: "user" | "assistant"; content: string }>,
  };
}

function runTurn(input: {
  turn: TurnInput;
  gateState?: GateState | null;
  runState?: string | null;
  script: ConstructorParameters<typeof ScriptedModel>[0];
}): Promise<TurnBoundary> {
  return runGovAgentTurn({
    gateState: input.gateState ?? null,
    runState: input.runState ?? null,
    turn: input.turn,
    live: live(),
    conversationId: "conv-1",
    correlationId: "corr-1",
    signal: new AbortController().signal,
    attachments: [],
    deps: deps(input.script),
  });
}

describe("runGovAgentTurn — information flow", () => {
  it("streams a plain answer and stays active", async () => {
    const boundary = await runTurn({
      turn: { type: "message", text: "halo", attachmentIds: [] },
      script: [{ kind: "text", text: "Halo! Ada yang bisa dibantu?" }],
    });
    expect(boundary.publicState).toBe("active");
    expect(boundary.terminal).toBe(false);
    expect(boundary.runState).toBeNull();
    const assistant = boundary.messages.find((message) => message.role === "assistant");
    expect(assistant?.content).toContain("Halo!");
    expect(boundary.messages.some((message) => message.role === "user" && message.content === "halo")).toBe(true);
  });

  it("keeps attachment IDs as separate safe metadata on user messages", async () => {
    const attachmentId = "00000000-0000-4000-8000-000000000010";
    const boundary = await runTurn({
      turn: { type: "message", text: "Baca file ini", attachmentIds: [attachmentId] },
      script: [{ kind: "text", text: "Sudah saya baca." }],
    });

    const user = boundary.messages.find((message) => message.role === "user");
    const assistant = boundary.messages.find((message) => message.role === "assistant");
    expect(user?.attachmentIds).toEqual([attachmentId]);
    expect(assistant?.attachmentIds).toEqual([]);
    expect(user?.content).not.toContain(attachmentId);
  });
});

describe("runGovAgentTurn — submission journey", () => {
  const submitCall = { kind: "tool_call", tool: "submit_ppid_submit_request", arguments: { nik: "3201234567890001" } } as const;

  it("interrupts on the submit tool and ends the turn with a consent prompt", async () => {
    const boundary = await runTurn({
      turn: { type: "message", text: "nik saya 3201234567890001, tolong ajukan", attachmentIds: [] },
      script: [submitCall],
    });
    expect(boundary.publicState).toBe("awaiting_consent");
    expect(boundary.terminal).toBe(false);
    expect(boundary.runState).not.toBeNull();
    expect(boundary.gateState.pendingPrompt?.kind).toBe("consent");
    expect(boundary.gateState.operation).toBe("ppid_submit_request");
    expect(boundary.events.some((event) => event.type === "prompt" && event.prompt.kind === "consent")).toBe(true);
  });

  it("consent accepted advances to a review prompt without a model call", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
    });
    const consentId = first.gateState.consentId!;
    const second = await runTurn({
      turn: { type: "consent", consentId, accepted: true },
      gateState: first.gateState,
      runState: first.runState,
      script: [],
    });
    expect(second.publicState).toBe("awaiting_review");
    expect(second.gateState.pendingPrompt?.kind).toBe("review");
    expect(second.runState).toBe(first.runState);
  });

  it("review then confirmation accepted resumes the run and dispatches", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall, { kind: "text", text: "Pengajuan terkirim. Nomor: T-1" }],
    });
    const second = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: true },
      gateState: first.gateState, runState: first.runState, script: [],
    });
    const third = await runTurn({
      turn: { type: "review", accepted: true },
      gateState: second.gateState, runState: second.runState, script: [],
    });
    expect(third.publicState).toBe("awaiting_confirmation");
    const fourth = await runTurn({
      turn: { type: "confirmation", confirmationId: third.gateState.confirmationId!, accepted: true },
      gateState: third.gateState, runState: third.runState,
      script: [{ kind: "text", text: "Pengajuan terkirim. Nomor: T-1" }],
    });
    expect(fourth.publicState).toBe("completed");
    expect(fourth.terminal).toBe(true);
    expect(fourth.mutationOutcome).toBe("known");
    expect(fourth.runState).toBeNull();
    expect(fourth.messages.some((message) => message.content.includes("T-1"))).toBe(true);
  });

  it("consent rejected resumes so the agent cancels politely and completes", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
    });
    const second = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: false },
      gateState: first.gateState, runState: first.runState,
      script: [{ kind: "text", text: "Baik, pengajuan dibatalkan." }],
    });
    expect(second.publicState).toBe("completed");
    expect(second.terminal).toBe(true);
    expect(second.mutationOutcome).toBe("none");
  });

  it("review edit rejects, resumes, and re-gates the corrected tool call with an bumped reviewVersion", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
    });
    const consented = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: true },
      gateState: first.gateState, runState: first.runState, script: [],
    });
    const edited = await runTurn({
      turn: { type: "review", accepted: false, editField: "nik" },
      gateState: consented.gateState, runState: consented.runState,
      script: [submitCall, submitCall],
    });
    expect(edited.publicState).toBe("awaiting_review");
    expect(edited.gateState.reviewVersion).toBe(1);
    expect(edited.gateState.checklist.consentRecorded).toBe(true);
  });

  it("fields-missing rejection resumes immediately so the agent asks for the rest", async () => {
    const boundary = await runTurn({
      turn: { type: "message", text: "ajukan dong", attachmentIds: [] },
      script: [
        { kind: "tool_call", tool: "submit_ppid_submit_request", arguments: { nik: "123" } },
        { kind: "text", text: "Boleh NIK 16 digitnya?" },
      ],
    });
    expect(boundary.publicState).toBe("active");
    expect(boundary.terminal).toBe(false);
    expect(boundary.messages.find((message) => message.role === "assistant")?.content).toContain("NIK");
  });
});

describe("runGovAgentTurn — failure handling", () => {
  it("maps a corrupt run state to SNAPSHOT_INVALID and fails the conversation", async () => {
    const promptConfirmationId = crypto.randomUUID();
    const boundary = await runTurn({
      turn: { type: "confirmation", confirmationId: promptConfirmationId, accepted: true },
      gateState: {
        ...initialGateState(),
        pendingPrompt: { kind: "confirmation", confirmationId: promptConfirmationId, operation: "x", reviewVersion: 0, summary: "s" },
        operation: "ppid_submit_request",
      },
      runState: "{not-json",
      script: [],
    });
    expect(boundary.publicState).toBe("failed");
    expect(boundary.terminal).toBe(true);
    expect(boundary.events.some((event) => event.type === "error" && event.code === "SNAPSHOT_INVALID")).toBe(true);
  });

  it("maps model connection failures to OLLAMA_UNAVAILABLE without touching run state", async () => {
    class DownModel extends ScriptedModel {
      override async getResponse(): Promise<never> {
        throw new Error("fetch failed: ECONNREFUSED");
      }
    }
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "halo", attachmentIds: [] },
      live: live(),
      conversationId: "conv-1",
      correlationId: "corr-1",
      signal: new AbortController().signal,
      attachments: [],
      deps: { ...deps([]), model: new DownModel([]) },
    });
    expect(boundary.events.some((event) => event.type === "error" && event.code === "OLLAMA_UNAVAILABLE" && event.retryable)).toBe(true);
    expect(boundary.runState).toBeNull();
    expect(boundary.publicState).toBe("active");
  });
});

describe("runEphemeralGovAgentCase — read-only evaluation isolation", () => {
  it("filters every mutation tool and unreferenced endpoints out of the evaluation config", () => {
    const filtered = filterLiveConfigForEvaluation(live());
    expect(filtered.tools.length).toBe(0);
    expect(filtered.tools.some((tool) => tool.mutation)).toBe(false);
    expect(filtered.tools.some((tool) => !tool.available)).toBe(false);
    expect(filtered.mcpEndpoints.length).toBe(0);
  });

  it("cannot reach mutation dispatch from a filtered evaluation live config", async () => {
    const dispatch = vi.fn(async () => ({ outcome: "submitted" as const, message: "Terkirim." }));
    const submitCall = {
      kind: "tool_call" as const,
      tool: "submit_ppid_submit_request",
      arguments: { nik: "3201234567890001" },
    };

    await expect(runEphemeralGovAgentCase({
      live: live(),
      prompt: "tolong ajukan",
      signal: new AbortController().signal,
      conversationId: "conv-eval-1",
      deps: {
        model: new ScriptedModel([submitCall, { kind: "text", text: "Selesai." }]),
        dispatch,
      },
    })).rejects.toThrow();

    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns the final assistant text and called read-only tool names from events", async () => {
    const result = await runEphemeralGovAgentCase({
      live: live(),
      prompt: "halo",
      signal: new AbortController().signal,
      conversationId: "conv-eval-2",
      deps: { model: new ScriptedModel([{ kind: "text", text: "Halo! Ada yang bisa dibantu?" }]) },
    });
    expect(result.response).toContain("Halo!");
    expect(result.toolCalls).toEqual([]);
  });

  it("surfaces SDK maxTurns exhaustion as a technical case error, not a ready result", async () => {
    await expect(runEphemeralGovAgentCase({
      live: live(),
      prompt: "cari dokumen",
      signal: new AbortController().signal,
      conversationId: "conv-eval-max",
      deps: { model: new MaxTurnsModel([]) },
    })).rejects.toThrow(EVALUATION_MAX_TURNS_EXCEEDED);
  });

  it("keeps a streamed fallback message as a ready result instead of a maxTurns technical failure", async () => {
    const result = await runEphemeralGovAgentCase({
      live: live(),
      prompt: "tolong ajukan pengajuan",
      signal: new AbortController().signal,
      conversationId: "conv-eval-fallback",
      deps: { model: new StreamedFallbackModel() },
    });
    expect(result.response).toBe("Maaf, tidak paham.");
  });
});
