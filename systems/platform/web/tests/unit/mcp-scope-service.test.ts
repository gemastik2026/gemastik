import { describe, expect, it, vi } from "vitest";
import type { ResourceScope } from "@/lib/resources/scope";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  checkMcpConnection: vi.fn(),
  discoverTools: vi.fn(),
  callMcpTool: vi.fn(),
  encryptCredential: vi.fn(),
  credentialKeyFromEnv: vi.fn(),
  toPostgresBytea: vi.fn(),
  validateMcpEndpoint: vi.fn(),
  mcpEndpointOptions: vi.fn(),
}));

const actorId = "00000000-0000-4000-8000-000000000101";
const institutionId = "00000000-0000-4000-8000-000000000102";
const connectionId = "00000000-0000-4000-8000-000000000103";
const toolId = "00000000-0000-4000-8000-000000000104";

const institutionScope: ResourceScope = {
  kind: "institution",
  institutionId,
  institutionSlug: "test-institution",
};

const platformScope: ResourceScope = {
  kind: "platform",
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: mocks.from,
    rpc: mocks.rpc,
  }),
}));

vi.mock("@/lib/mcp/gateway", () => ({
  checkMcpConnection: mocks.checkMcpConnection,
  discoverTools: mocks.discoverTools,
  callMcpTool: mocks.callMcpTool,
}));

vi.mock("@/lib/mcp/crypto", () => ({
  encryptCredential: mocks.encryptCredential,
  credentialKeyFromEnv: mocks.credentialKeyFromEnv,
  toPostgresBytea: mocks.toPostgresBytea,
}));

vi.mock("@/lib/mcp/endpoint-policy", () => ({
  validateMcpEndpoint: mocks.validateMcpEndpoint,
  mcpEndpointOptions: mocks.mcpEndpointOptions,
}));

function mockSelect(rows: unknown[] | null, error: unknown = null) {
  const builder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: rows, error }),
    ilike: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: rows?.[0] ?? null, error }),
    single: vi.fn().mockResolvedValue({ data: rows?.[0] ?? null, error }),
  };
  return builder;
}

import {
  getMcpConnectionPage,
} from "@/lib/mcp/queries";

import {
  saveConnection,
  checkConnection,
  discoverConnectionTools,
  assertPpidAdapterToolNames,
  PPID_ADAPTER_TOOL_NAMES,
  setToolActive,
  deleteConnection,
  testTool,
  getMcpConnectionDetail,
} from "@/lib/mcp/service";

describe("scope-aware MCP queries", () => {
  it("getMcpConnectionPage filters by institution scope", async () => {
    const rows = [{ id: connectionId, name: "Test", endpoint: "https://mcp.example.test/mcp", auth_type: "none", status: "unknown", discovery_revision: 0, last_checked_at: null }];
    mocks.from.mockReturnValue(mockSelect(rows));

    const page = await getMcpConnectionPage(institutionScope, { search: undefined, health: undefined, cursor: null, limit: 25 });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ id: connectionId, name: "Test" });
  });

  it("getMcpConnectionPage filters by platform scope", async () => {
    const builder = mockSelect([]);
    mocks.from.mockReturnValue(builder);

    await getMcpConnectionPage(platformScope, { search: undefined, health: undefined, cursor: null, limit: 25 });

    expect(builder.eq).toHaveBeenCalledWith("owner_scope", "platform");
    expect(builder.is).toHaveBeenCalledWith("institution_id", null);
  });
});

describe("scope-aware MCP service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockReset();
    mocks.validateMcpEndpoint.mockReset().mockImplementation(async (endpoint: string) => new URL(endpoint));
    mocks.mcpEndpointOptions.mockReset().mockReturnValue({});
  });

  describe("saveConnection", () => {
    it("creates connection via RPC with scope params", async () => {
      const createdId = crypto.randomUUID();
      mocks.rpc.mockResolvedValue({ data: createdId, error: null });

      const result = await saveConnection({
        actorId,
        scope: institutionScope,
        name: "Test Connection",
        endpoint: "https://mcp.example.test/mcp",
        authType: "none",
        referenceAdapter: false,
      });

      expect(mocks.rpc).toHaveBeenCalledWith("create_mcp_connection", expect.objectContaining({
        p_actor_id: actorId,
        p_owner_scope: "institution",
        p_institution_id: institutionId,
        p_name: "Test Connection",
      }));
      expect(result).toEqual({ id: createdId });
    });

    it("updates connection and preserves credential when bearerToken is empty", async () => {
      const existingId = connectionId;
      mocks.rpc.mockResolvedValue({ data: existingId, error: null });

      const result = await saveConnection({
        actorId,
        scope: institutionScope,
        id: existingId,
        name: "Updated Connection",
        endpoint: "https://mcp.example.test/mcp",
        authType: "bearer_token",
        referenceAdapter: false,
      });

      expect(mocks.rpc).toHaveBeenCalledWith("update_mcp_connection", expect.objectContaining({
        p_connection_id: existingId,
        p_replace_credential: false,
      }));
      expect(result).toEqual({ id: existingId });
    });

    it("encrypts and replaces credential when new bearerToken provided", async () => {
      const existingId = connectionId;
      mocks.rpc.mockResolvedValue({ data: existingId, error: null });
      mocks.encryptCredential.mockReturnValue({ ciphertext: Buffer.from("encrypted"), iv: Buffer.from("iv"), tag: Buffer.from("tag") });
      mocks.credentialKeyFromEnv.mockReturnValue(Buffer.alloc(32));
      mocks.toPostgresBytea.mockImplementation((b: Buffer) => `\\x${b.toString("hex")}`);

      await saveConnection({
        actorId,
        scope: institutionScope,
        id: existingId,
        name: "Updated Connection",
        endpoint: "https://mcp.example.test/mcp",
        authType: "bearer_token",
        bearerToken: "a".repeat(32),
        referenceAdapter: false,
      });

      expect(mocks.rpc).toHaveBeenCalledWith("update_mcp_connection", expect.objectContaining({
        p_replace_credential: true,
      }));
    });

    it("rejects bearer_token without token on create", async () => {
      await expect(saveConnection({
        actorId,
        scope: institutionScope,
        name: "Missing Token",
        endpoint: "https://mcp.example.test/mcp",
        authType: "bearer_token",
        referenceAdapter: false,
      })).rejects.toThrow("Bearer token diperlukan.");
    });
  });

  describe("checkConnection", () => {
    it("loads connection by scope and checks health", async () => {
      const connectionRow = {
        id: connectionId,
        owner_scope: "institution",
        institution_id: institutionId,
        endpoint: "https://mcp.example.test/mcp",
        reference_adapter: false,
        auth_type: "none",
        encrypted_credential: null,
        credential_iv: null,
        credential_tag: null,
        status: "unknown",
      };
      mocks.from.mockReturnValue(mockSelect([connectionRow]));
      mocks.checkMcpConnection.mockResolvedValue({ status: "healthy", checkedAt: "2026-07-27T00:00:00.000Z", metadata: {} });
      mocks.rpc.mockResolvedValue({ data: null, error: null });

      const health = await checkConnection({
        actorId,
        scope: institutionScope,
        connectionId,
      });

      expect(mocks.from).toHaveBeenCalledWith("mcp_connections");
      expect(mocks.checkMcpConnection).toHaveBeenCalled();
      expect(health.status).toBe("healthy");
    });

    it("throws MCP_CONNECTION_NOT_FOUND when not found", async () => {
      mocks.from.mockReturnValue(mockSelect(null));

      await expect(checkConnection({
        actorId,
        scope: institutionScope,
        connectionId,
      })).rejects.toThrow("Koneksi MCP tidak ditemukan.");
    });
  });

  describe("discoverConnectionTools", () => {
    it("discovers tools and replaces via RPC with scope", async () => {
      const connectionRow = {
        id: connectionId,
        owner_scope: "institution",
        institution_id: institutionId,
        endpoint: "https://mcp.example.test/mcp",
        reference_adapter: false,
        auth_type: "none",
        encrypted_credential: null,
        credential_iv: null,
        credential_tag: null,
        status: "healthy",
      };
      mocks.from.mockReturnValue(mockSelect([connectionRow]));
      mocks.discoverTools.mockResolvedValue([{ name: "test-tool", description: "A test tool", inputSchema: {}, capabilityMetadata: {} }]);
      mocks.rpc.mockResolvedValue({ data: 1, error: null });

      const result = await discoverConnectionTools({
        actorId,
        scope: institutionScope,
        connectionId,
      });

      expect(mocks.rpc).toHaveBeenCalledWith("replace_mcp_discovery", expect.objectContaining({
        p_actor_id: actorId,
        p_owner_scope: "institution",
        p_institution_id: institutionId,
      }));
      expect(result).toEqual({ revision: 1, toolCount: 1 });
    });

    it("rejects an invalid PPID catalog before the discovery persistence RPC", async () => {
      const connectionRow = {
        id: connectionId,
        owner_scope: "institution",
        institution_id: institutionId,
        endpoint: "https://mcp.example.test/mcp",
        reference_adapter: false,
        auth_type: "none",
        encrypted_credential: null,
        credential_iv: null,
        credential_tag: null,
        status: "healthy",
      };
      mocks.from.mockReturnValue(mockSelect([connectionRow]));
      mocks.discoverTools.mockResolvedValue([
        ...PPID_ADAPTER_TOOL_NAMES.map((name) => ({
          name: name === "ppid.search_public_information" ? "ppid.unknown" : name,
          description: "",
          inputSchema: {},
          capabilityMetadata: {},
        })),
      ]);

      await expect(discoverConnectionTools(
        { actorId, scope: institutionScope, connectionId },
        { validateTools: assertPpidAdapterToolNames },
      )).rejects.toThrow("PPID Adapter discovery catalog is not the expected seven-tool catalog.");
      expect(mocks.rpc).not.toHaveBeenCalledWith("replace_mcp_discovery", expect.anything());
    });

    it("throws when connection is not healthy", async () => {
      const connectionRow = {
        id: connectionId,
        owner_scope: "institution",
        institution_id: institutionId,
        endpoint: "https://mcp.example.test/mcp",
        reference_adapter: false,
        auth_type: "none",
        encrypted_credential: null,
        credential_iv: null,
        credential_tag: null,
        status: "unhealthy",
      };
      mocks.from.mockReturnValue(mockSelect([connectionRow]));

      await expect(discoverConnectionTools({
        actorId,
        scope: institutionScope,
        connectionId,
      })).rejects.toThrow("Discovery requires a healthy connection.");
    });
  });

  describe("setToolActive", () => {
    it("activates a tool via RPC with scope", async () => {
      mocks.rpc.mockResolvedValue({ data: null, error: null });

      await setToolActive({
        actorId,
        scope: institutionScope,
        connectionId,
        toolId,
        active: true,
      });

      expect(mocks.rpc).toHaveBeenCalledWith("set_mcp_tool_active", {
        p_actor_id: actorId,
        p_owner_scope: "institution",
        p_institution_id: institutionId,
        p_connection_id: connectionId,
        p_tool_id: toolId,
        p_is_active: true,
      });
    });

    it("deactivates a tool via RPC", async () => {
      mocks.rpc.mockResolvedValue({ data: null, error: null });

      await setToolActive({
        actorId,
        scope: institutionScope,
        connectionId,
        toolId,
        active: false,
      });

      expect(mocks.rpc).toHaveBeenCalledWith("set_mcp_tool_active", expect.objectContaining({
        p_is_active: false,
      }));
    });
  });

  describe("deleteConnection", () => {
    it("deletes connection via RPC with scope", async () => {
      mocks.rpc.mockResolvedValue({ data: null, error: null });

      await deleteConnection({
        actorId,
        scope: institutionScope,
        connectionId,
      });

      expect(mocks.rpc).toHaveBeenCalledWith("delete_mcp_connection", {
        p_actor_id: actorId,
        p_owner_scope: "institution",
        p_institution_id: institutionId,
        p_connection_id: connectionId,
      });
    });
  });

  describe("testTool", () => {
    it("tests a tool with scope filtering", async () => {
      const toolRow = {
        id: toolId,
        name: "test-tool",
        input_schema: { type: "object", additionalProperties: false },
        is_active: true,
        connection_id: connectionId,
        mcp_connections: {
          id: connectionId,
          owner_scope: "institution",
          institution_id: institutionId,
          endpoint: "https://mcp.example.test/mcp",
          reference_adapter: false,
          auth_type: "none",
          encrypted_credential: null,
          credential_iv: null,
          credential_tag: null,
        },
      };
      mocks.from.mockReturnValue(mockSelect([toolRow]));
      mocks.callMcpTool.mockResolvedValue({ status: "success", retryable: false });

      const result = await testTool({
        actorId,
        scope: institutionScope,
        toolId,
        input: {},
      });

      expect(mocks.callMcpTool).toHaveBeenCalled();
      expect(result.status).toBe("success");
    });

    it("throws when tool is not found in scope", async () => {
      mocks.from.mockReturnValue(mockSelect(null));

      await expect(testTool({
        actorId,
        scope: institutionScope,
        toolId,
        input: {},
      })).rejects.toThrow("MCP tool tidak ditemukan.");
    });
  });
});
