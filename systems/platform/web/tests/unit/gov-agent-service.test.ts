import { beforeEach, describe, expect, it, vi } from "vitest";
import { GovAgentServiceImpl } from "@/lib/gov-agent/service";
import type { GovAgentRepository } from "@/lib/gov-agent/repository";
import type { TurnRequest, ConversationView } from "@/lib/gov-agent/contracts";
import { runGovAgentWorkflow } from "@/lib/gov-agent/workflow";
import { loadPublishedGovAgent } from "@/lib/gov-agent/published-agent";
import type { PublishedGovAgent } from "@/lib/gov-agent/published-agent";

vi.mock("@/lib/gov-agent/published-agent", () => ({
  loadPublishedGovAgent: vi.fn(),
}));

vi.mock("@/lib/gov-agent/workflow", () => ({
  runGovAgentWorkflow: vi.fn(),
}));

vi.mock("server-only", () => ({}));

function mockPublishedAgent(): PublishedGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    versionId: "ver-1",
    name: "Test Agent",
    instructions: "Test instructions",
    fallbackMessage: "Maaf, ada kendala teknis.",
    accessPolicies: [],
    skills: [],
  };
}

function uuid(id = 1): string {
  return `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
}

function makeRepo(): GovAgentRepository {
  return {
    createConversation: vi.fn().mockResolvedValue({ id: uuid(1), version: 0 }),
    loadOwnedConversation: vi.fn(),
    loadView: vi.fn(),
    beginTurn: vi.fn(),
    loadSnapshot: vi.fn(),
    commitBoundary: vi.fn().mockResolvedValue({ version: 1, messageIds: [uuid(3)] }),
    finishTurn: vi.fn().mockResolvedValue(undefined),
    deleteConversation: vi.fn().mockResolvedValue(true),
  };
}

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<Record<string, unknown>[]> {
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
    vi.mocked(loadPublishedGovAgent).mockResolvedValue(mockPublishedAgent());
  });

  describe("createConversation", () => {
    it("creates a conversation and returns the view", async () => {
      const repo = makeRepo();
      const service = new GovAgentServiceImpl(repo);
      const view = await service.createConversation("hash-1");
      expect(view.conversationId).toBe(uuid(1));
      expect(view.version).toBe(0);
      expect(view.state).toBe("routing");
      expect(view.messages).toEqual([]);
      expect(view.prompt).toBeNull();
    });
  });

  describe("getConversation", () => {
    it("returns the loaded view", async () => {
      const repo = makeRepo();
      const expected: ConversationView = {
        conversationId: uuid(1), version: 1,
        state: "completed", messages: [], prompt: null,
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
      await expect(service.getConversation(uuid(1), "hash-1")).rejects.toThrow("CONVERSATION_NOT_FOUND");
    });
  });

  describe("deleteConversation", () => {
    it("deletes via repository", async () => {
      const repo = makeRepo();
      const service = new GovAgentServiceImpl(repo);
      await service.deleteConversation(uuid(1), "hash-1");
      expect(repo.deleteConversation).toHaveBeenCalledWith({
        conversationId: uuid(1), bindingHash: "hash-1",
      });
    });
  });

  describe("runTurn", () => {
    function makeRequest(overrides?: Partial<TurnRequest>): TurnRequest {
      return {
        expectedVersion: 0,
        idempotencyKey: uuid(10),
        input: { type: "message", text: "Halo" },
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
        conversationId: uuid(1), bindingHash: "hash-1",
        request: makeRequest(), correlationId: uuid(20),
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
          id: uuid(2), conversationId: uuid(1),
          idempotencyKey: uuid(10), status: "completed",
          finalState: "completed", finalVersion: 2,
          messageId: uuid(3), safeErrorCode: null,
        },
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1), bindingHash: "hash-1",
        request: makeRequest(), correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events).toHaveLength(3);
      expect(events[0]).toMatchObject({ type: "session" });
      expect(events[1]).toMatchObject({ type: "state", state: "completed" });
      expect(events[2]).toMatchObject({ type: "done", messageId: uuid(3), finalState: "completed" });
    });

    it("streams MUTATION_UNKNOWN for existing running turn", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "existing",
        turn: {
          id: uuid(2), conversationId: uuid(1),
          idempotencyKey: uuid(10), status: "running",
          finalState: null, finalVersion: null,
          messageId: null, safeErrorCode: null,
        },
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1), bindingHash: "hash-1",
        request: makeRequest(), correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({ type: "error", code: "MUTATION_UNKNOWN" });
      expect(events[1]).toMatchObject({ type: "done" });
    });

    it("streams MUTATION_UNKNOWN for idempotency_conflict", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "idempotency_conflict",
      });
      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1), bindingHash: "hash-1",
        request: makeRequest(), correlationId: uuid(20),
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
        conversation: { id: uuid(1), institutionId: "inst-1", agentId: "agent-1",
          agentVersionId: "ver-1", publicState: "routing", version: 0, expiresAt: "" },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      vi.mocked(runGovAgentWorkflow).mockResolvedValue({
        snapshot: {
          schemaVersion: 1, state: "completed", intent: null,
          selectedSkillId: null, sensitiveRefs: {}, completedFields: [],
          pendingPrompt: null, confirmationId: null, mutationActionId: null,
          caseReference: null,
        },
        engineSnapshot: {},
        events: [
          { version: 1, type: "state", state: "completed" },
          { version: 1, type: "done", messageId: uuid(3), finalState: "completed", snapshotVersion: 1 },
        ],
        messages: [{
          id: uuid(3), role: "assistant", content: "Halo ada yang bisa dibantu?",
          status: "committed" as const, citations: [],
        }],
        audit: { action: "information_answer", state: "completed", timestamp: new Date().toISOString(), correlationId: uuid(20) },
        terminal: true,
        mutationOutcome: "none" as const,
      });

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1), bindingHash: "hash-1",
        request: makeRequest(), correlationId: uuid(20),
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
      expect(repo.finishTurn).toHaveBeenCalledTimes(1);
    });

    it("handles signal abort during workflow", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: { id: uuid(1), institutionId: "inst-1", agentId: "agent-1",
          agentVersionId: "ver-1", publicState: "routing", version: 0, expiresAt: "" },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      const controller = new AbortController();
      vi.mocked(runGovAgentWorkflow).mockImplementation(async (_input) => {
        controller.abort();
        return {
          snapshot: {
            schemaVersion: 1, state: "handoff", intent: null,
            selectedSkillId: null, sensitiveRefs: {}, completedFields: [],
            pendingPrompt: null, confirmationId: null, mutationActionId: null,
            caseReference: null,
          },
          engineSnapshot: {},
          events: [],
          messages: [],
          audit: { action: "aborted", state: "handoff", timestamp: new Date().toISOString(), correlationId: uuid(20) },
          terminal: false,
          mutationOutcome: "unknown" as const,
        };
      });

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1), bindingHash: "hash-1",
        request: makeRequest(), correlationId: uuid(20),
        signal: controller.signal,
      });
      const events = await collectStream(stream);
      expect(events.length).toBeGreaterThanOrEqual(1);
      expect(events[0].type).toBe("session");
      expect(repo.finishTurn).toHaveBeenCalled();
    });

    it("handles non-abort workflow failure", async () => {
      const repo = makeRepo();
      repo.beginTurn = vi.fn().mockResolvedValue({
        kind: "started",
        turnId: uuid(2),
        conversation: { id: uuid(1), institutionId: "inst-1", agentId: "agent-1",
          agentVersionId: "ver-1", publicState: "routing", version: 0, expiresAt: "" },
      });
      repo.loadSnapshot = vi.fn().mockResolvedValue(null);

      vi.mocked(runGovAgentWorkflow).mockRejectedValue(new Error("Workflow crashed"));

      const service = new GovAgentServiceImpl(repo);
      const stream = await service.runTurn({
        conversationId: uuid(1), bindingHash: "hash-1",
        request: makeRequest(), correlationId: uuid(20),
        signal: new AbortController().signal,
      });
      const events = await collectStream(stream);
      expect(events.filter((e) => e.type === "error")).toHaveLength(1);
      expect(repo.finishTurn).toHaveBeenCalledWith(
        expect.objectContaining({ status: "failed" }),
      );
    });
  });
});
