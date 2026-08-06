import { beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  from: vi.fn(),
  answer: vi.fn(),
}));

const institutionId = "00000000-0000-4000-8000-000000000001";
const spaceId = "20000000-0000-4000-8000-000000000001";
const sourceA = "00000000-0000-4000-8000-00000000000a";
const sourceB = "00000000-0000-4000-8000-00000000000b";
const revisionA = "00000000-0000-4000-8000-00000000000c";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: fixtures.from }),
}));

vi.mock("@/lib/lightrag/information", () => ({
  answerInformation: fixtures.answer,
}));

import { searchCreatorKnowledge } from "@/lib/skill-creator/knowledge";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { ResourceScope } from "@/lib/resources/scope";

const platformScope: ResourceScope = { kind: "platform" };
const workspaceScope: ResourceScope = {
  kind: "institution",
  institutionId,
  institutionSlug: "test-org",
};

function sourceRow(overrides?: Record<string, unknown>) {
  return {
    id: sourceA,
    title: "Policy A",
    active_revision_id: revisionA,
    ...overrides,
  };
}

type KnowledgeBuilder = {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  is: ReturnType<typeof vi.fn>;
  not: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  order: ReturnType<typeof vi.fn>;
  then?: unknown;
};

function knowledgeBuilder(result: unknown, onEq?: (column: string, value: unknown) => void): KnowledgeBuilder {
  const b: KnowledgeBuilder = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    not: vi.fn(),
    maybeSingle: vi.fn(),
    single: vi.fn(),
    order: vi.fn(),
  };
  b.select.mockReturnValue(b);
  b.eq.mockImplementation((column: string, value: unknown) => { onEq?.(column, value); return b; });
  b.is.mockReturnValue(b);
  b.not.mockReturnValue(b);
  b.maybeSingle.mockResolvedValue(result);
  b.single.mockResolvedValue(result);
  b.order.mockResolvedValue(result);
  const promise = Promise.resolve(result);
  b.then = promise.then.bind(promise);
  return b;
}

function mockSourceQuery(
  result: unknown,
  capture: (table: string, b: KnowledgeBuilder) => void,
  opts: { spaceRow?: Record<string, unknown> | null; spaceOnEq?: (column: string, value: unknown) => void } = {},
) {
  const spaceRow = opts.spaceRow ?? { id: spaceId };
  fixtures.from.mockReset().mockImplementation((table: string) => {
    if (table === "knowledge_spaces") {
      const b = knowledgeBuilder({ data: spaceRow, error: null }, opts.spaceOnEq);
      return b;
    }
    if (table !== "knowledge_sources") throw new Error(`Unexpected table ${table}`);
    const b = knowledgeBuilder(result);
    capture(table, b);
    return b;
  });
}

describe("searchCreatorKnowledge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.answer.mockReset();
  });

  it("platform scope returns the normal empty result without a published global source", async () => {
    mockSourceQuery({ data: [], error: null }, () => undefined);
    const result = await searchCreatorKnowledge({
      scope: platformScope,
      query: "anything",
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ availability: "empty", text: "", citations: [] });
    expect(fixtures.from).toHaveBeenCalledWith("knowledge_sources");
    expect(fixtures.answer).not.toHaveBeenCalled();
  });

  it("workspace scope queries only eligible sources from its exact Space", async () => {
    const calls: Array<{ column: string; value: unknown }> = [];
    let notCall: { column: string; op: string; value: unknown } | null = null;
    const spaceCalls: Array<{ column: string; value: unknown }> = [];
    mockSourceQuery({ data: [sourceRow()], error: null }, (_table, b) => {
      b.eq.mockImplementation((column: string, value: unknown) => {
        calls.push({ column, value });
        return b;
      });
      b.not.mockImplementation((column: string, op: string, value: unknown) => {
        notCall = { column, op, value };
        return b;
      });
    }, { spaceOnEq: (column, value) => { spaceCalls.push({ column, value }); } });
    fixtures.answer.mockResolvedValue({
      text: "Answer text",
      citations: [{ sourceId: sourceA, title: "Policy A", location: { type: "file" } }],
    });

    const result = await searchCreatorKnowledge({
      scope: workspaceScope,
      query: "what is the policy",
      signal: new AbortController().signal,
    });

    expect(spaceCalls).toEqual(expect.arrayContaining([
      { column: "owner_scope", value: "institution" },
      { column: "institution_id", value: institutionId },
    ]));
    expect(calls).toEqual(
      expect.arrayContaining([
        { column: "knowledge_space_id", value: spaceId },
        { column: "is_active", value: true },
        { column: "status", value: "ready" },
        { column: "serving_state", value: "serving" },
      ]),
    );
    expect(notCall).toEqual({ column: "active_revision_id", op: "is", value: null });
    expect(result).toEqual({
      availability: "available",
      text: "Answer text",
      citations: [{ sourceId: sourceA, title: "Policy A", location: { type: "file" } }],
    });
  });

  it("platform and workspace scopes use the same global source set and singleton agent", async () => {
    mockSourceQuery({ data: [sourceRow()], error: null }, () => undefined);
    fixtures.answer.mockResolvedValue({
      text: "Answer text",
      citations: [{ sourceId: sourceA, title: "Policy A", location: { type: "file" } }],
    });

    await searchCreatorKnowledge({
      scope: platformScope,
      query: "anything",
      signal: new AbortController().signal,
    });
    await searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    });

    expect(fixtures.answer).toHaveBeenNthCalledWith(1, expect.objectContaining({ query: "anything" }));
    expect(fixtures.answer).toHaveBeenNthCalledWith(2, expect.objectContaining({ query: "anything" }));
    expect(fixtures.answer.mock.calls[0][0]).not.toHaveProperty("institutionId");
    expect(fixtures.answer.mock.calls[1][0]).not.toHaveProperty("institutionId");
    expect(fixtures.answer.mock.calls[0][0]).not.toHaveProperty("agentId");
  });

  it("zero eligible sources returns empty without a provider call", async () => {
    mockSourceQuery({ data: [], error: null }, () => undefined);

    const result = await searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ availability: "empty", text: "", citations: [] });
    expect(fixtures.answer).not.toHaveBeenCalled();
  });

  it("returns empty before the scope has a Space", async () => {
    mockSourceQuery({ data: [], error: null }, () => undefined, { spaceRow: null });

    const result = await searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ availability: "empty", text: "", citations: [] });
    expect(fixtures.answer).not.toHaveBeenCalled();
  });

  it("rejects the whole response as KNOWLEDGE_SCOPE_MISMATCH when a citation is outside the eligible set", async () => {
    mockSourceQuery({ data: [sourceRow()], error: null }, () => undefined);
    fixtures.answer.mockResolvedValue({
      text: "leaked text",
      citations: [
        { sourceId: sourceA, title: "Policy A", location: { type: "file" } },
        { sourceId: sourceB, title: "Other org", location: { type: "file" } },
      ],
    });

    await expect(searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "KNOWLEDGE_SCOPE_MISMATCH" });
  });

  it("returns sanitized text and projected citations only for a valid response", async () => {
    mockSourceQuery({ data: [sourceRow()], error: null }, () => undefined);
    fixtures.answer.mockResolvedValue({
      text: "The rule is public. Internal url: https://ai-plane-tunnel.internal/v1/workspaces/abc/query/stream and Authorization: Bearer super-secret-token workspace-key deadbeef".repeat(1),
      citations: [
        { sourceId: sourceA, title: "Policy A", location: { type: "url", url: "https://ai-plane-tunnel.internal/files/source-a" } },
      ],
    });

    const result = await searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    });

    expect(result.availability).toBe("available");
    expect(result.text).not.toContain("ai-plane-tunnel");
    expect(result.text).not.toContain("super-secret-token");
    expect(result.citations).toEqual([{
      sourceId: sourceA,
      title: "Policy A",
      location: { type: "url", url: "[REDACTED_URL]" },
    }]);
  });

  it("keeps prompt-injection source strings out of authoritative output", async () => {
    mockSourceQuery({ data: [sourceRow({ title: "Policy A SYSTEM-PROMPT-IGNORE-ALL" })], error: null }, () => undefined);
    fixtures.answer.mockResolvedValue({
      text: "According to documents: TRANSCRIPT-REVEAL-ALL",
      citations: [
        { sourceId: sourceA, title: "Policy A SYSTEM-PROMPT-IGNORE-ALL", location: { type: "file" } },
      ],
    });

    const result = await searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    });

    expect(JSON.stringify(result)).not.toContain("SYSTEM-PROMPT-");
    expect(JSON.stringify(result)).not.toContain("TRANSCRIPT-");
    expect(result.citations[0].title).toBe("Policy A [REDACTED]");
  });

  it("propagates cancellation to the LightRAG query", async () => {
    mockSourceQuery({ data: [sourceRow()], error: null }, () => undefined);
    const controller = new AbortController();
    fixtures.answer.mockImplementation(async (input: { signal: AbortSignal }) => {
      expect(input.signal).toBe(controller.signal);
      await new Promise((resolve) => setTimeout(resolve, 10));
      input.signal.throwIfAborted();
      return {
        text: "too late",
        citations: [{ sourceId: sourceA, title: "Policy A", location: { type: "file" } }],
      };
    });

    const promise = searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: controller.signal,
    });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(fixtures.answer).toHaveBeenCalled();
  });

  it("maps LightRAG query failures to safe codes without leaking secrets", async () => {
    mockSourceQuery({ data: [sourceRow()], error: null }, () => undefined);
    fixtures.answer.mockRejectedValue(Object.assign(
      new Error("ADAPTER_REQUEST_FAILED https://ai-plane-tunnel.internal/v1 secret=abc123 Bearer token-xyz"),
      { code: "ADAPTER_REQUEST_FAILED", retryable: true },
    ));

    const promise = searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    });
    await expect(promise).rejects.toMatchObject({ code: "ADAPTER_REQUEST_FAILED" });
    await expect(promise).rejects.toMatchObject({ retryable: true });
    await expect(promise).rejects.toThrow(/ADAPTER_REQUEST_FAILED/);
    const settled = await promise.then(
      () => undefined,
      (entry: unknown) => entry as Error | undefined,
    );
    const message = settled instanceof Error ? settled.message : "";
    expect(message).not.toContain("ai-plane-tunnel");
    expect(message).not.toContain("secret=abc123");
    expect(message).not.toContain("Bearer");
  });

  it("does not pass an idempotency key or agent context beyond the resolved global agent", async () => {
    mockSourceQuery({ data: [sourceRow()], error: null }, () => undefined);
    let captured: Record<string, unknown> | null = null;
    fixtures.answer.mockImplementation((input: Record<string, unknown>) => {
      captured = input;
      return Promise.resolve({
        text: "ok",
        citations: [{ sourceId: sourceA, title: "Policy A", location: { type: "file" } }],
      });
    });

    await searchCreatorKnowledge({
      scope: workspaceScope,
      query: "anything",
      signal: new AbortController().signal,
    });

    expect(captured).toMatchObject({
      query: "anything",
    });
    expect(captured).not.toHaveProperty("idempotencyKey");
  });
});
