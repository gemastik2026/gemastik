import { beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  callMcpTool: vi.fn(),
  sanitizeTrace: vi.fn(),
}));

const realSanitizeTrace = vi.hoisted(() => ({
  fn: null as ((input: unknown) => unknown) | null,
}));

const actorId = "00000000-0000-4000-8000-000000000001";
const institutionId = "00000000-0000-4000-8000-000000000002";
const otherInstitutionId = "00000000-0000-4000-8000-000000000003";
const platformConnectionId = "00000000-0000-4000-8000-000000000004";
const instConnectionId = "00000000-0000-4000-8000-000000000005";
const otherConnectionId = "00000000-0000-4000-8000-000000000006";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: fixtures.from, rpc: fixtures.rpc }),
}));

vi.mock("@/lib/mcp/gateway", () => ({
  callMcpTool: fixtures.callMcpTool,
}));

vi.mock("@/lib/mcp/sanitize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mcp/sanitize")>();
  realSanitizeTrace.fn = actual.sanitizeTrace;
  return { ...actual, sanitizeTrace: fixtures.sanitizeTrace };
});

import { callCreatorReadOnlyMcp, listCreatorMcpTools } from "@/lib/skill-creator/mcp";
import { institutionScope, platformScope, type ResourceScope } from "@/lib/resources/scope";

type Builder = {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  is: ReturnType<typeof vi.fn>;
  not: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  order: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  then?: unknown;
};

function resolvingBuilder(awaitedResult: unknown, singleResult: unknown = awaitedResult): Builder {
  const b: Builder = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    not: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    maybeSingle: vi.fn(),
    single: vi.fn(),
  };
  b.select.mockReturnValue(b);
  b.eq.mockReturnValue(b);
  b.is.mockReturnValue(b);
  b.not.mockReturnValue(b);
  b.in.mockReturnValue(b);
  b.order.mockReturnValue(b);
  b.maybeSingle.mockResolvedValue(singleResult);
  b.single.mockResolvedValue(singleResult);
  const promise = Promise.resolve(awaitedResult);
  b.then = promise.then.bind(promise);
  return b;
}

function platformConnection(overrides?: Record<string, unknown>) {
  return {
    id: platformConnectionId,
    owner_scope: "platform",
    institution_id: null,
    status: "healthy",
    endpoint: "https://mcp.example.test/platform",
    reference_adapter: false,
    auth_type: "none",
    encrypted_credential: null,
    credential_iv: null,
    credential_tag: null,
    ...overrides,
  };
}

function institutionConnection(overrides?: Record<string, unknown>) {
  return {
    id: instConnectionId,
    owner_scope: "institution",
    institution_id: institutionId,
    status: "healthy",
    endpoint: "https://mcp.example.test/inst",
    reference_adapter: false,
    auth_type: "none",
    encrypted_credential: null,
    credential_iv: null,
    credential_tag: null,
    ...overrides,
  };
}

function toolRow(overrides?: Record<string, unknown>) {
  return {
    id: "00000000-0000-4000-8000-000000000007",
    connection_id: instConnectionId,
    name: "lookup",
    qualified_name: "test-org/lookup",
    description: "Lookup tool",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: { id: { type: "string" } },
    },
    capability_metadata: { annotations: { readOnlyHint: true } },
    is_active: true,
    mcp_connections: institutionConnection(),
    ...overrides,
  };
}

const platformScopeValue: ResourceScope = platformScope();
const workspaceScopeValue: ResourceScope = institutionScope({
  institutionId,
  institutionSlug: "test-org",
});

function fromMock(options: {
  scope: ResourceScope;
  tools: unknown[];
  toolSingle?: unknown;
}) {
  fixtures.from.mockReset().mockImplementation((table: string) => {
    if (table === "profiles") {
      return resolvingBuilder(
        { data: { global_role: "platform_admin", disabled_at: null }, error: null },
        { data: { global_role: "platform_admin", disabled_at: null }, error: null },
      );
    }
    if (table === "institution_members") {
      return resolvingBuilder(
        { data: { user_id: actorId, status: "active", role: "institution_admin" }, error: null },
        { data: { user_id: actorId, status: "active", role: "institution_admin" }, error: null },
      );
    }
    if (table === "mcp_tools") {
      return resolvingBuilder(
        { data: options.tools, error: null },
        options.toolSingle ?? { data: null, error: null },
      );
    }
    throw new Error(`Unexpected table ${table}`);
  });
}

const readOnlyMeta = (readOnlyHint: unknown) => ({ annotations: { readOnlyHint } });

describe("listCreatorMcpTools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.callMcpTool.mockReset().mockResolvedValue({ status: "success", result: { ok: true }, retryable: false });
    fixtures.sanitizeTrace.mockReset().mockImplementation((input: unknown) => realSanitizeTrace.fn!(input));
  });

  it("platform scope lists only platform-owned connections", async () => {
    fromMock({
      scope: platformScopeValue,
      tools: [
        toolRow({
          id: "00000000-0000-4000-8000-00000000000b",
          qualified_name: "platform/platform_lookup",
          mcp_connections: platformConnection(),
        }),
        toolRow({
          id: "00000000-0000-4000-8000-00000000000c",
          qualified_name: "test-org/tenant_lookup",
          mcp_connections: institutionConnection(),
        }),
      ],
    });

    const tools = await listCreatorMcpTools({ scope: platformScopeValue, actorId });

    expect(tools.map((tool) => tool.qualifiedName)).toEqual(["platform/platform_lookup"]);
  });

  it("workspace scope lists its institution plus platform connections, never another institution", async () => {
    fromMock({
      scope: workspaceScopeValue,
      tools: [
        toolRow({
          id: "00000000-0000-4000-8000-00000000000b",
          qualified_name: "platform/platform_lookup",
          mcp_connections: platformConnection(),
        }),
        toolRow({
          id: "00000000-0000-4000-8000-00000000000c",
          qualified_name: "test-org/tenant_lookup",
          mcp_connections: institutionConnection(),
        }),
        toolRow({
          id: "00000000-0000-4000-8000-00000000000d",
          qualified_name: "other-org/foreign_lookup",
          mcp_connections: {
            ...institutionConnection(),
            id: otherConnectionId,
            institution_id: otherInstitutionId,
          },
        }),
      ],
    });

    const tools = await listCreatorMcpTools({ scope: workspaceScopeValue, actorId });

    const names = tools.map((tool) => tool.qualifiedName).sort();
    expect(names).toEqual(["platform/platform_lookup", "test-org/tenant_lookup"]);
  });

  it("offers only active tools on healthy connections with an explicit read-only hint", async () => {
    fromMock({
      scope: workspaceScopeValue,
      tools: [
        toolRow({ qualified_name: "test-org/read_only" }),
        toolRow({ qualified_name: "test-org/inactive", is_active: false }),
        toolRow({ qualified_name: "test-org/unhealthy", mcp_connections: institutionConnection({ status: "unhealthy" }) }),
        toolRow({ qualified_name: "test-org/no_annotation", capability_metadata: {} }),
      ],
    });

    const tools = await listCreatorMcpTools({ scope: workspaceScopeValue, actorId });

    expect(tools.map((tool) => tool.qualifiedName)).toEqual(["test-org/read_only"]);
  });

  it.each([
    ["false", false],
    ["missing", undefined],
    ["null", null],
    ["malformed", { readOnlyHint: "yes" }],
    ["ambiguous array", [{ readOnlyHint: true }]],
  ])("denies %s read-only annotations", async (_label, hint) => {
    fromMock({
      scope: workspaceScopeValue,
      tools: [
        toolRow({
          qualified_name: "test-org/ambiguous",
          capability_metadata: readOnlyMeta(hint),
        }),
      ],
    });

    const tools = await listCreatorMcpTools({ scope: workspaceScopeValue, actorId });
    expect(tools).toEqual([]);
  });
});

describe("callCreatorReadOnlyMcp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.callMcpTool.mockReset().mockResolvedValue({ status: "success", result: { ok: true }, retryable: false });
    fixtures.sanitizeTrace.mockReset().mockImplementation((input: unknown) => realSanitizeTrace.fn!(input));
  });

  function readyCall(options: { overrides?: Record<string, unknown>; scope?: ResourceScope } = {}) {
    const row = toolRow(options.overrides);
    fromMock({
      scope: options.scope ?? workspaceScopeValue,
      tools: [],
      toolSingle: { data: row, error: null },
    });
    return row;
  }

  it("reloads state immediately before invocation so a newly deactivated tool is denied", async () => {
    readyCall({ overrides: { is_active: false } });

    await expect(callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_TOOL_UNAVAILABLE" });
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("denies a newly unhealthy connection before invocation", async () => {
    readyCall({ overrides: { mcp_connections: institutionConnection({ status: "unhealthy" }) } });

    await expect(callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_TOOL_UNAVAILABLE" });
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("denies mutation and ambiguous tools without calling the gateway", async () => {
    for (const metadata of [
      { annotations: { readOnlyHint: false } },
      {},
      null,
      { annotations: "readOnlyHint" },
    ]) {
      readyCall({ overrides: { capability_metadata: metadata } });
      await expect(callCreatorReadOnlyMcp({
        scope: workspaceScopeValue,
        actorId,
        qualifiedName: "test-org/lookup",
        arguments: { id: "1" },
        signal: new AbortController().signal,
      })).rejects.toMatchObject({ code: "CREATOR_MCP_READ_ONLY_REQUIRED" });
    }
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("denies unknown tools without calling the gateway", async () => {
    readyCall({});
    fixtures.from.mockReset().mockImplementation((table: string) => {
      if (table === "institution_members") {
        return resolvingBuilder({ data: { user_id: actorId, status: "active", role: "institution_admin" }, error: null });
      }
      if (table === "mcp_tools") {
        return resolvingBuilder({ data: [], error: null }, { data: null, error: null });
      }
      throw new Error(`Unexpected table ${table}`);
    });

    await expect(callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/missing",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_TOOL_UNAVAILABLE" });
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("denies another institution's tool in workspace scope", async () => {
    readyCall({
      overrides: {
        qualified_name: "other-org/foreign_lookup",
        mcp_connections: { ...institutionConnection(), id: otherConnectionId, institution_id: otherInstitutionId },
      },
    });

    await expect(callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "other-org/foreign_lookup",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_SCOPE_MISMATCH" });
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("rejects arguments that fail the selected schema through validateToolArguments", async () => {
    readyCall({});

    await expect(callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: 123 },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_ARGUMENTS_INVALID" });
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("passes only the server-side encrypted connection record to the gateway", async () => {
    const encrypted = "\\xdeadbeef";
    readyCall({
      overrides: {
        mcp_connections: institutionConnection({
          encrypted_credential: encrypted,
          credential_iv: "\\xcafe",
          credential_tag: "\\xbeef",
          auth_type: "bearer_token",
        }),
      },
    });

    await callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    });

    expect(fixtures.callMcpTool).toHaveBeenCalledTimes(1);
    const [connection] = fixtures.callMcpTool.mock.calls[0];
    expect(connection).toMatchObject({ id: instConnectionId, endpoint: "https://mcp.example.test/inst" });
    expect(Buffer.isBuffer(connection.encryptedCredential)).toBe(true);
    expect(Buffer.isBuffer(connection.credentialIv)).toBe(true);
    expect(Buffer.isBuffer(connection.credentialTag)).toBe(true);
    expect(Object.keys(connection)).not.toContain("bearerToken");
    expect(Object.keys(connection)).not.toContain("plaintext");
    expect(Object.keys(connection)).not.toContain("credential");
    expect(JSON.stringify(connection)).not.toContain("super-secret-plaintext");
  });

  it("calls the gateway with the exact read-only shape and operation signal", async () => {
    const signal = new AbortController().signal;
    readyCall({});

    const result = await callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal,
    });

    expect(fixtures.callMcpTool).toHaveBeenCalledWith(
      expect.objectContaining({ id: instConnectionId }),
      "lookup",
      { id: "1" },
      false,
      undefined,
      signal,
    );
    expect(result).toEqual({ qualifiedName: "test-org/lookup", result: { ok: true } });
  });

  it("removes secret-shaped and endpoint data from sanitized output", async () => {
    readyCall({});
    fixtures.callMcpTool.mockResolvedValue({
      status: "success",
      result: {
        ok: true,
        data: [{
          token: "super-secret-token-value",
          endpoint: "https://mcp.secret.internal/v1/call",
          label: "visible",
        }],
      },
      retryable: false,
    });

    const result = await callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("super-secret-token-value");
    expect(serialized).not.toContain("mcp.secret.internal");
    expect(serialized).toContain("visible");
  });

  it("fails with CREATOR_MCP_RESULT_TOO_LARGE when sanitized JSON exceeds 128 KiB", async () => {
    readyCall({});
    fixtures.sanitizeTrace.mockReturnValue({ oversized: "x".repeat(200_000) });

    await expect(callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_RESULT_TOO_LARGE" });
  });

  it("aborts before invocation without touching the gateway and returns a safe cancellation code", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal: controller.signal,
    })).rejects.toMatchObject({ code: "CREATOR_MCP_CANCELLED" });
    expect(fixtures.callMcpTool).not.toHaveBeenCalled();
  });

  it("maps an aborted gateway call to a safe cancellation code", async () => {
    const controller = new AbortController();
    const signal = controller.signal;
    readyCall({});
    fixtures.callMcpTool.mockResolvedValue({
      status: "error",
      error: "MCP request cancelled",
      retryable: true,
    });

    const promise = callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal,
    });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ code: "CREATOR_MCP_CANCELLED" });
  });

  it("propagates a gateway failure as a safe retryable code without leaking details", async () => {
    readyCall({});
    fixtures.callMcpTool.mockResolvedValue({
      status: "error",
      error: "Bearer secret-value authorization=xyz token=abc endpoint=https://mcp.secret.internal",
      retryable: true,
    });

    const promise = callCreatorReadOnlyMcp({
      scope: workspaceScopeValue,
      actorId,
      qualifiedName: "test-org/lookup",
      arguments: { id: "1" },
      signal: new AbortController().signal,
    });
    await expect(promise).rejects.toMatchObject({ code: "CREATOR_MCP_CALL_FAILED" });
    const settled = await promise.then(
      () => undefined,
      (entry: unknown) => entry as Error | undefined,
    );
    const message = settled instanceof Error ? settled.message : "";
    expect(message).not.toContain("secret-value");
    expect(message).not.toContain("abc123");
    expect(message).not.toContain("mcp.secret.internal");
  });
});
