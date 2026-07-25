import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => {
  const resultMap = new Map<string, { data: unknown; error: null } | { data: null; error: null }>();
  const claimedKeys = new Set<string>();
  const rpc = vi.fn((name: string, args: Record<string, unknown>) => {
    if (name === "claim_mcp_mutation_idempotency") {
      const key = args.idempotency_key as string;
      if (claimedKeys.has(key)) return { data: false, error: null };
      claimedKeys.add(key);
      return { data: true, error: null };
    }
    return { data: null, error: null };
  });
  return { resultMap, rpc, reset() { resultMap.clear(); claimedKeys.clear(); } };
});

function mockQueryBuilder(resultKey: string) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    maybeSingle: vi.fn(),
  };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.maybeSingle.mockImplementation(async () => store.resultMap.get(resultKey) ?? { data: null, error: null });
  return builder;
}

const fakeGateway = vi.hoisted(() => ({
  callMcpTool: vi.fn(),
}));

const secret = vi.hoisted(() => "test-secret-thirty-two-chars-long!!");

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => mockQueryBuilder(table),
    rpc: (name: string, args: Record<string, unknown>) => store.rpc(name, args),
  }),
}));

vi.mock("@/lib/mcp/gateway", () => ({
  callMcpTool: fakeGateway.callMcpTool,
}));

import { resolveEffect, createConfirmationToken, verifyConfirmationToken, requestEvaluationMcpCall } from "@/lib/skill-evaluations/mcp-bridge";
import type { EvaluationMappedTool } from "@/lib/skill-evaluations/mcp-bridge";

const sessionId = "00000000-0000-4000-8000-000000000001";
const institutionId = "00000000-0000-4000-8000-000000000002";
const agentId = "00000000-0000-4000-8000-000000000003";
const skillId = "00000000-0000-4000-8000-000000000004";
const toolId = "00000000-0000-4000-8000-000000000005";
const connectionId = "00000000-0000-4000-8000-000000000006";
const skillRevisionId = "00000000-0000-4000-8000-000000000007";
const idempotencyKey = "00000000-0000-4000-8000-000000000008";
const confirmationId = "00000000-0000-4000-8000-000000000009";

function makeTool(overrides: Partial<EvaluationMappedTool> = {}): EvaluationMappedTool {
  return {
    serverName: "https://mcp.example.test/mcp",
    toolId,
    toolName: "test-tool",
    inputSchema: { type: "object", additionalProperties: false },
    active: true,
    mapped: true,
    effect: "mutation",
    classificationRevision: 1,
    ...overrides,
  };
}

function sessionRow(state = "running") {
  return {
    id: sessionId,
    institution_id: institutionId,
    agent_id: agentId,
    skill_revision_id: skillRevisionId,
    state,
    mcp_confirmation_secret: secret,
    classification_revision: 1,
  };
}

function skillRevisionRow() {
  return {
    id: skillRevisionId,
    skill_id: skillId,
    classification_revision: 1,
    tools: [{ toolId, name: "test-tool", mutation: true, requiresConfirmation: true }],
  };
}

function mappingRow() {
  return {
    tool_id: toolId,
    is_mutation: true,
    requires_confirmation: true,
    mcp_tools: {
      id: toolId,
      name: "test-tool",
      input_schema: { type: "object", additionalProperties: false },
      is_active: true,
      institution_id: institutionId,
      connection_id: connectionId,
      mcp_connections: {
        id: connectionId,
        institution_id: institutionId,
        endpoint: "https://mcp.example.test/mcp",
        reference_adapter: false,
        auth_type: "none",
        encrypted_credential: null,
        credential_iv: null,
        credential_tag: null,
      },
    },
  };
}

describe("resolveEffect", () => {
  it.each([
    ["missing", null, 1],
    ["inactive", makeTool({ active: false }), 1],
    ["unmapped", makeTool({ mapped: false }), 1],
    ["stale", makeTool({ classificationRevision: 0 }), 1],
    ["conflicting", makeTool({ classificationRevision: 2 }), 1],
  ])("treats %s tool as mutation", (_label, tool, sessionRevision) => {
    expect(resolveEffect(tool, sessionRevision)).toBe("mutation");
  });

  it("treats classified read as read", () => {
    expect(resolveEffect(makeTool({ effect: "read" }), 1)).toBe("read");
  });

  it("treats classified mutation as mutation", () => {
    expect(resolveEffect(makeTool({ effect: "mutation" }), 1)).toBe("mutation");
  });
});

describe("createConfirmationToken / verifyConfirmationToken", () => {
  it("creates and verifies a valid token", () => {
    const expiresAt = Date.now() + 300_000;
    const aHash = "abc123";
    const token = createConfirmationToken(secret, sessionId, institutionId, agentId, skillId, toolId, aHash, confirmationId, expiresAt);
    const verified = verifyConfirmationToken(token, secret);
    expect(verified.sessionId).toBe(sessionId);
    expect(verified.toolId).toBe(toolId);
    expect(verified.confirmationId).toBe(confirmationId);
    expect(verified.argumentHash).toBe(aHash);
  });

  it("rejects an invalid signature", () => {
    const token = "aW52YWxpZC1wYXlsb2Fk.switchedsignature";
    expect(() => verifyConfirmationToken(token, secret)).toThrow("CONFIRMATION_TOKEN_INVALID");
  });

  it("rejects a token with a different secret", () => {
    const expiresAt = Date.now() + 300_000;
    const token = createConfirmationToken("other-secret", sessionId, institutionId, agentId, skillId, toolId, "hash", confirmationId, expiresAt);
    expect(() => verifyConfirmationToken(token, secret)).toThrow("CONFIRMATION_TOKEN_INVALID");
  });

  it("rejects malformed token", () => {
    expect(() => verifyConfirmationToken("no-dot-separator", secret)).toThrow("INVALID_TOKEN");
  });
});

describe("requestEvaluationMcpCall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.reset();
    store.resultMap.set("skill_evaluation_sessions", { data: sessionRow(), error: null });
    store.resultMap.set("skill_revisions", { data: skillRevisionRow(), error: null });
    store.resultMap.set("skill_mcp_tools", { data: mappingRow(), error: null });
    fakeGateway.callMcpTool.mockResolvedValue({ status: "success", result: { ok: true }, retryable: false });
  });

  it("rejects unknown session", async () => {
    store.resultMap.set("skill_evaluation_sessions", { data: null, error: null });
    const res = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
    });
    expect(res.type).toBe("error");
    expect(res).toMatchObject({ code: "SESSION_NOT_FOUND" });
  });

  it("rejects non-active session", async () => {
    store.resultMap.set("skill_evaluation_sessions", { data: sessionRow("completed"), error: null });
    const res = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
    });
    expect(res.type).toBe("error");
    expect(res).toMatchObject({ code: "SESSION_NOT_ACTIVE" });
  });

  it("treats unmapped tool as mutation requiring confirmation", async () => {
    store.resultMap.set("skill_mcp_tools", { data: null, error: null });
    const res = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "unknown-tool", arguments: {},
    });
    expect(res.type).toBe("confirmation_required");
    expect(fakeGateway.callMcpTool).not.toHaveBeenCalled();
  });

  it("dispatches read call directly with bounded retry", async () => {
    const readMapping = mappingRow();
    readMapping.is_mutation = false;
    store.resultMap.set("skill_mcp_tools", { data: readMapping, error: null });
    store.resultMap.set("skill_revisions", {
      data: {
        ...skillRevisionRow(),
        tools: [{ toolId, name: "test-tool", mutation: false, requiresConfirmation: false }],
      },
      error: null,
    });
    fakeGateway.callMcpTool.mockResolvedValue({ status: "success", result: { data: "ok" }, retryable: false });

    const res = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
    });
    expect(res.type).toBe("result");
    expect(fakeGateway.callMcpTool).toHaveBeenCalledTimes(1);
  });

  it("returns confirmation_required for mutation and dispatches on approval exactly once", async () => {
    const first = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
    });
    expect(first.type).toBe("confirmation_required");
    expect(fakeGateway.callMcpTool).not.toHaveBeenCalled();

    if (first.type !== "confirmation_required") throw new Error("unexpected");
    fakeGateway.callMcpTool.mockResolvedValue({ status: "unknown", retryable: false });

    const token = first.confirmationToken;
    const approved = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
      confirmationToken: token,
      idempotencyKey,
    });

    const replay = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
      confirmationToken: token,
      idempotencyKey,
    });
    expect(replay.type).toBe("error");

    expect(fakeGateway.callMcpTool).toHaveBeenCalledTimes(1);
  });

  it("dispatches approved mutation with success result", async () => {
    fakeGateway.callMcpTool.mockResolvedValue({ status: "success", result: { completed: true }, retryable: false });

    const first = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
    });
    expect(first.type).toBe("confirmation_required");
    if (first.type !== "confirmation_required") throw new Error("unexpected");

    const approved = await requestEvaluationMcpCall({
      sessionId, institutionId, agentId, skillId, toolName: "test-tool", arguments: {},
      confirmationToken: first.confirmationToken,
      idempotencyKey,
    });
    expect(approved.type).toBe("result");
    if (approved.type === "result") {
      expect(approved.output).toContain("completed");
    }
  });
});
