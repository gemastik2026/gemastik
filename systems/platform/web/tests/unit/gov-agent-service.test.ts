import { beforeEach, describe, expect, it, vi } from "vitest";
import { GovAgentServiceImpl } from "@/lib/gov-agent/service";
import type { GovAgentRepository } from "@/lib/gov-agent/repository";
import type { TurnRequest, ConversationView } from "@/lib/gov-agent/contracts";
import { runGovAgentTurn } from "@/lib/gov-agent/turn-runner";
import { loadLiveGovAgent, resolveConfiguredLiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import { deleteConversationAttachmentObjects } from "@/lib/gov-agent/attachments/cleanup";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";

const { resolveTurnAttachments, resolveConversationAttachments, assertTurnAttachmentsSendable } =
  vi.hoisted(() => ({
    resolveTurnAttachments: vi.fn(),
    resolveConversationAttachments: vi.fn(),
    assertTurnAttachmentsSendable: vi.fn(),
  }));

vi.mock("@/lib/gov-agent/live-agent", () => ({
  loadLiveGovAgent: vi.fn(),
  resolveConfiguredLiveGovAgent: vi.fn(),
}));

vi.mock("@/lib/gov-agent/turn-runner", () => ({
  runGovAgentTurn: vi.fn(),
}));

vi.mock("@/lib/gov-agent/attachments/cleanup", () => ({
  deleteConversationAttachmentObjects: vi.fn(),
}));

vi.mock("@/lib/gov-agent/attachments/runtime", () => ({
  resolveTurnAttachments,
  resolveConversationAttachments,
  assertTurnAttachmentsSendable,
  buildTurnModelInput: vi.fn(),
  readTurnAttachmentArtifacts: vi.fn(),
  loadAttachmentDocuments: vi.fn(),
}));

vi.mock("@/lib/gov-agent/attachments/repository", () => {
  class MockAttachmentRepository {
    listLinkedFormAttachments = vi.fn().mockResolvedValue([]);
  }
  return { AttachmentRepositoryImpl: MockAttachmentRepository };
});

vi.mock("server-only", () => ({}));

function mockLiveAgent(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Test Agent",
    description: "",
    instructions: "Test instructions",
    fallbackMessage: "Maaf, ada kendala teknis.",
    accessPolicies: [],
    documentPolicies: [],
    skills: [],
    knowledge: [],
    tools: [],
    mcpEndpoints: [],
  };
}

function uuid(id = 1): string {
  return `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
}

function view(overrides?: Partial<ConversationView>): ConversationView {
  return {
    conversationId: uuid(1),
    version: 1,
    state: "active",
    messages: [],
    prompt: null,
    ...overrides,
  };
}

function makeRepo(): GovAgentRepository {
  return {
    createConversation: vi.fn().mockResolvedValue({ id: uuid(1), version: 0 }),
    resumeOrCreateConversation: vi.fn().mockResolvedValue({
      id: uuid(1),
      version: 0,
      sessionStatus: "active",
      createdAt: new Date().toISOString(),
    }),
    loadOwnedConversation: vi.fn(),
    loadOwnedConversationByBinding: vi.fn(),
    loadView: vi.fn(),
    beginTurn: vi.fn(),
    loadSnapshot: vi.fn(),
    commitBoundary: vi.fn().mockResolvedValue({ version: 1, messageIds: [uuid(3)] }),
    finishTurn: vi.fn().mockResolvedValue(undefined),
    touchSession: vi.fn().mockResolvedValue(undefined),
    requestCleanup: vi.fn().mockResolvedValue(undefined),
    deleteConversation: vi.fn().mockResolvedValue(true),
    listCommittedMessages: vi.fn().mockResolvedValue([]),
  };
}

async function collectStream(
  stream: ReadableStream<Uint8Array>,
): Promise<Record<string, unknown>[]> {
  const reader = stream.getReader();
  const results: Record<string, unknown>[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    results.push(JSON.parse(new TextDecoder().decode(value).trim()));
  }
  return results;
}

describe("GovAgentServiceImpl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadLiveGovAgent).mockResolvedValue(mockLiveAgent());
    vi.mocked(resolveConfiguredLiveGovAgent).mockResolvedValue(mockLiveAgent());
    resolveTurnAttachments.mockResolvedValue([]);
    resolveConversationAttachments.mockResolvedValue([]);
    assertTurnAttachmentsSendable.mockImplementation(() => undefined);
  });

  describe("createConversation", () => {
    it("creates a conversation and returns the view", async () => {
      const repo = makeRepo();
      const service = new GovAgentServiceImpl(repo);
      const view = await service.createConversation("hash-1");
      expect(view.conversationId).toBe(uuid(1));
      expect(view.version).toBe(0);
      expect(view.state).toBe("active");
      expect(view.messages).toEqual([]);
      expect(view.prompt).toBeNull();
    });
  });

  describe("getConversation", () => {
    it("returns the loaded view", async () => {
      const repo = makeRepo();
      const expected: ConversationView = {
        conversationId: uuid(1),
        version: 1,
        state: "completed",
        messages: [],
        prompt: null,
      };
      repo.loadView = vi.fn().mockResolvedValue(expected);
      const service = new GovAgentServiceImpl(repo);
      const view = await service.getConversation(uuid(1), "hash-1");
      expect(view).toEqual(expected);
    });

    it("throws on missing conversation", async () => {
      const repo = makeRepo();
      repo.loadView = vi.fn().mockResolvedValue(null);
      const service = new GovAgentServiceImpl(repo);
      await expect(service.getConversation(uuid(1), "hash-1")).rejects.toThrow(
        "CONVERSATION_NOT_FOUND",
      );
    });
  });

  describe("deleteConversation", () => {
    it("removes attachment blobs before deleting conversation", async () => {
      const repo = makeRepo();
      const service = new GovAgentServiceImpl(repo);
      await service.deleteConversation(uuid(1), "hash-1");
      expect(deleteConversationAttachmentObjects).toHaveBeenCalledWith({ conversationId: uuid(1) });
      expect(repo.deleteConversation).toHaveBeenCalledWith({
        conversationId: uuid(1),
        bindingHash: "hash-1",
      });
    });

    it("throws on unauthorized deletion", async () => {
      const repo = makeRepo();
      repo.deleteConversation = vi.fn().mockResolvedValue(false);
      const service = new GovAgentServiceImpl(repo);
      await expect(service.deleteConversation(uuid(1), "hash-1")).rejects.toThrow("UNAUTHORIZED");
    });
  });

  describe("resumeConversation", () => {
    it("resumes the cookie-owned active conversation", async () => {
      const repo = makeRepo();
      repo.resumeOrCreateConversation = vi.fn().mockResolvedValue({
        id: uuid(1),
        version: 2,
        sessionStatus: "active",
        createdAt: "2026-07-25T00:00:00.000Z",
      });
      repo.loadView = vi.fn().mockResolvedValue(view({ version: 2 }));
      await expect(
        new GovAgentServiceImpl(repo).resumeConversation("a".repeat(64)),
      ).resolves.toMatchObject({ conversationId: uuid(1), version: 2 });
    });
  });

  describe("newConversation", () => {
    it("marks current cleanup_pending and creates a new conversation", async () => {
      const repo = makeRepo();
      repo.loadOwnedConversationByBinding = vi.fn().mockResolvedValue({
        id: uuid(1),
        institutionId: "inst-1",
        agentId: "agent-1",
        publicState: "routing",
        version: 2,
        sessionStatus: "active",
        expiresAt: new Date().toISOString(),
      });
      repo.resumeOrCreateConversation = vi.fn().mockResolvedValue({
        id: uuid(2),
        version: 0,
        sessionStatus: "active",
        createdAt: "2026-07-26T00:00:00.000Z",
      });
      repo.loadView = vi.fn().mockResolvedValue(view({ conversationId: uuid(2), version: 0 }));
      const service = new GovAgentServiceImpl(repo);
      const result = await service.newConversation("hash-1");
      expect(repo.loadOwnedConversationByBinding).toHaveBeenCalledWith("hash-1");
      expect(repo.requestCleanup).toHaveBeenCalledWith({
        conversationId: uuid(1),
        bindingHash: "hash-1",
      });
      expect(result.conversationId).toBe(uuid(2));
      expect(result.version).toBe(0);
    });
  });

  describe("runTurn", () => {
    function makeRequest(overrides?: Partial<TurnRequest>): TurnRequest {
      return {
        expectedVersion: 0,
        idempotencyKey: uuid(10),
        input: { type: "message", text: "Halo", attachmentIds: [] },
        ...overrides,
      };
    }

    it("streams version conflict on stale version", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "conflict",
        actualVersion: 1,
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ type: "error", code: "VERSION_CONFLICT" });
      expect(events[1]).toMatchObject({ type: "done", finalState: "failed" });
    });

    it("streams existing completed turn", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "existing",
        turn: {
          id: uuid(2),
          conversationId: uuid(1),
          idempotencyKey: uuid(10),
          status: "completed",
          finalState: "completed",
          finalVersion: 2,
          messageId: uuid(3),
          safeErrorCode: null,
        },
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events).toHaveLength(3);
      expect(events[0]).toMatchObject({ type: "session" });
      expect(events[1]).toMatchObject({ type: "state", state: "completed" });
      expect(events[2]).toMatchObject({
        type: "done",
        messageId: uuid(3),
        finalState: "completed",
      });
    });

    it("streams MUTATION_UNKNOWN for existing running turn", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "existing",
        turn: {
          id: uuid(2),
          conversationId: uuid(1),
          idempotencyKey: uuid(10),
          status: "running",
          finalState: null,
          finalVersion: null,
          messageId: null,
          safeErrorCode: null,
        },
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ type: "error", code: "MUTATION_UNKNOWN" });
      expect(events[1]).toMatchObject({ type: "done" });
    });

    it("replays a persisted pre-mutation internal failure as retryable", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "existing",
        turn: {
          id: uuid(2),
          conversationId: uuid(1),
          idempotencyKey: uuid(10),
          status: "failed",
          finalState: "failed",
          finalVersion: 3,
          messageId: null,
          safeErrorCode: "INTERNAL_ERROR",
        },
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        type: "error",
        code: "INTERNAL_ERROR",
        retryable: true,
      });
      expect(events[1]).toMatchObject({
        type: "done",
        finalState: "failed",
        snapshotVersion: 3,
      });
    });

    it.each(["OLLAMA_UNAVAILABLE", "MCP_UNAVAILABLE"] as const)(
      "replays a persisted %s dependency failure as retryable",
      async (safeErrorCode) => {
        const repo = makeRepo();
        repo.beginTurn = vi.fn().mockResolvedValue({
          kind: "existing",
          turn: {
            id: uuid(2),
            conversationId: uuid(1),
            idempotencyKey: uuid(10),
            status: "failed",
            finalState: "failed",
            finalVersion: 4,
            messageId: null,
            safeErrorCode,
          },
        });
        const service = new GovAgentServiceImpl(repo);
        const stream = await service.runTurn({
          conversationId: uuid(1),
          bindingHash: "hash-1",
          request: makeRequest(),
          correlationId: uuid(20),
          signal: new AbortController().signal,
        });
        const events = await collectStream(stream);
        expect(events[0]).toMatchObject({
          type: "error",
          code: safeErrorCode,
          retryable: true,
        });
        expect(events[1]).toMatchObject({ snapshotVersion: 4 });
      },
    );

    it("streams MUTATION_UNKNOWN for idempotency_conflict", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "idempotency_conflict",
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ type: "error", code: "MUTATION_UNKNOWN" });
    });

    it("runs workflow and streams events for a new turn", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: {
          id: uuid(1),
          institutionId: "inst-1",
          agentId: "agent-1",
          publicState: "routing",
          version: 0,
          expiresAt: "",
        },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      vi.mocked(runGovAgentTurn).mockResolvedValue({
        gateState: initialGateState(),
        runState: null,
        publicState: "completed",
        events: [
          { version: 1, type: "state", state: "completed" },
          {
            version: 1,
            type: "done",
            messageId: uuid(3),
            finalState: "completed",
            snapshotVersion: 1,
          },
        ],
        messages: [
          {
            id: uuid(3),
            role: "assistant",
            content: "Halo ada yang bisa dibantu?",
            status: "committed" as const,
            citations: [],
            attachmentIds: [],
          },
        ],
        audit: {
          action: "information_answer",
          state: "completed",
          timestamp: new Date().toISOString(),
          correlationId: uuid(20),
        },
        terminal: true,
        mutationOutcome: "none" as const,
      });

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events.length).toBeGreaterThanOrEqual(2);
      expect(events[0]).toMatchObject({ type: "session" });
      const stateEvents = events.filter((e) => e.type === "state");
      expect(stateEvents.length).toBeGreaterThanOrEqual(1);
      const doneEvents = events.filter((e) => e.type === "done");
      expect(doneEvents).toHaveLength(1);
      expect(repo.commitBoundary).toHaveBeenCalledTimes(1);
      expect(repo.commitBoundary).toHaveBeenCalledWith(
        expect.objectContaining({
          state: "completed",
          messages: [expect.objectContaining({ attachmentIds: [] })],
        }),
      );
      expect(runGovAgentTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          attachments: [],
          availableAttachments: [],
        }),
      );
      expect(repo.finishTurn).toHaveBeenCalledTimes(1);
    });

    it("does not commit a safe knowledge dependency failure so the citizen can retry", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: {
          id: uuid(1),
          institutionId: "inst-1",
          agentId: "agent-1",
          publicState: "active",
          version: 0,
          expiresAt: "",
        },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      vi.mocked(runGovAgentTurn).mockResolvedValue({
        gateState: initialGateState(),
        runState: null,
        publicState: "active",
        events: [{ version: 1, type: "error", code: "OLLAMA_UNAVAILABLE", retryable: true }],
        messages: [
          {
            id: uuid(3),
            role: "user",
            content: "Pajak daerah",
            status: "committed" as const,
            citations: [],
            attachmentIds: [],
          },
        ],
        audit: {
          action: "turn_pending",
          state: "active",
          timestamp: new Date().toISOString(),
          correlationId: uuid(20),
        },
        terminal: false,
        mutationOutcome: "none" as const,
      });

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);

      expect(repo.commitBoundary).not.toHaveBeenCalled();
      expect(repo.finishTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          finalState: "active",
          finalVersion: 0,
          safeErrorCode: "OLLAMA_UNAVAILABLE",
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "error",
          code: "OLLAMA_UNAVAILABLE",
          retryable: true,
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "done",
          messageId: null,
          finalState: "active",
          snapshotVersion: 0,
        }),
      );
    });

    it("rejects a pending parseable attachment before starting the model", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: {
          id: uuid(1),
          institutionId: "inst-1",
          agentId: "agent-1",
          publicState: "active",
          version: 0,
          expiresAt: "",
        },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);
      const pending: TurnAttachment = {
        id: uuid(30),
        displayName: "proposal.pdf",
        detectedMime: "application/pdf",
        byteSize: 100,
        checksum: "a".repeat(64),
        transportReady: true,
        contextKind: "document",
        contextState: "pending",
        contextFailureCode: null,
      };
      resolveTurnAttachments.mockResolvedValue([pending]);
      resolveConversationAttachments.mockResolvedValue([pending]);
      assertTurnAttachmentsSendable.mockImplementation(() => {
        throw Object.assign(new Error("ATTACHMENT_CONTEXT_NOT_READY"), {
          code: "ATTACHMENT_CONTEXT_NOT_READY",
        });
      });

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest({
          input: { type: "message", text: "Baca proposal", attachmentIds: [uuid(30)] },
        }),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "error",
          code: "ATTACHMENT_CONTEXT_NOT_READY",
          retryable: false,
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({ type: "done", finalState: "failed" }),
      );
      expect(runGovAgentTurn).not.toHaveBeenCalled();
      expect(repo.finishTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          safeErrorCode: "ATTACHMENT_CONTEXT_NOT_READY",
        }),
      );
    });

    it("handles signal abort during workflow", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: {
          id: uuid(1),
          institutionId: "inst-1",
          agentId: "agent-1",
          publicState: "routing",
          version: 0,
          expiresAt: "",
        },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      const controller = new AbortController();
      vi.mocked(runGovAgentTurn).mockImplementation(async (_input) => {
        controller.abort();
        return {
          gateState: initialGateState(),
          runState: null,
          publicState: "handoff",
          events: [],
          messages: [],
          audit: {
            action: "aborted",
            state: "handoff",
            timestamp: new Date().toISOString(),
            correlationId: uuid(20),
          },
          terminal: false,
          mutationOutcome: "unknown" as const,
        };
      });

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: controller.signal,
      });
      const events = await collectStream(stream);
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect(events[0].type).toBe("session");
      expect(repo.finishTurn).toHaveBeenCalled();
    });

    it("loads the global live agent with no arguments for every turn", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: {
          id: uuid(1),
          institutionId: "inst-1",
          agentId: "agent-1",
          publicState: "routing",
          version: 0,
          expiresAt: "",
        },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);
      vi.mocked(runGovAgentTurn).mockResolvedValue({
        gateState: initialGateState(),
        runState: null,
        publicState: "completed",
        events: [],
        messages: [],
        audit: {
          action: "information_answer",
          state: "completed",
          timestamp: new Date().toISOString(),
          correlationId: uuid(20),
        },
        terminal: true,
        mutationOutcome: "none" as const,
      });

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      await collectStream(stream);

      expect(loadLiveGovAgent).toHaveBeenCalledWith();
    });

    it("handles non-abort workflow failure", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: {
          id: uuid(1),
          institutionId: "inst-1",
          agentId: "agent-1",
          publicState: "routing",
          version: 0,
          expiresAt: "",
        },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      vi.mocked(runGovAgentTurn).mockRejectedValue(new Error("Workflow crashed"));

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events.filter((e) => e.type === "error")).toHaveLength(1);
      expect(events.filter((e) => e.type === "done")).toHaveLength(1);
      expect(repo.finishTurn).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
    });

    it("preserves MCP dependency failures as retryable MCP errors", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: {
          id: uuid(1),
          institutionId: "inst-1",
          agentId: "agent-1",
          publicState: "routing",
          version: 0,
          expiresAt: "",
        },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      vi.mocked(runGovAgentTurn).mockRejectedValue(
        Object.assign(new Error("MCP endpoint DNS lookup failed"), { code: "MCP_UNAVAILABLE" }),
      );

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1),
        bindingHash: "hash-1",
        request: makeRequest(),
        correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);

      expect(events).toContainEqual(
        expect.objectContaining({
          type: "error",
          code: "MCP_UNAVAILABLE",
          retryable: true,
        }),
      );
      expect(repo.finishTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          safeErrorCode: "MCP_UNAVAILABLE",
        }),
      );
    });
  });
});
