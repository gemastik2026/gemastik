import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
} from "@/lib/resources/management-context";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  checkMcpConnection: vi.fn(),
  discoverTools: vi.fn(),
  callMcpTool: vi.fn(),
  encryptCredential: vi.fn(),
  credentialKeyFromEnv: vi.fn(),
  toPostgresBytea: vi.fn(),
  fromPostgresBytea: vi.fn(),
  validateMcpEndpoint: vi.fn(),
  mcpEndpointOptions: vi.fn(),
}));

const actorId = "00000000-0000-4000-8000-000000000101";
const alphaId = "00000000-0000-4000-8000-000000000102";
const betaId = "00000000-0000-4000-8000-000000000103";
const platformConnectionId = "00000000-0000-4000-8000-000000000201";
const alphaConnectionId = "00000000-0000-4000-8000-000000000202";
const betaConnectionId = "00000000-0000-4000-8000-000000000203";
const betaToolId = "00000000-0000-4000-8000-000000000301";

const platformManagement = createPlatformManagementContext({
  id: actorId,
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
});

const alphaMembership = {
  institutionId: alphaId,
  institutionSlug: "alpha",
  institutionName: "Dinas Alpha",
  institutionLogoUrl: "",
  institutionStatus: "active" as const,
  membershipStatus: "active" as const,
  role: "institution_admin" as const,
};
const alphaActor: VerifiedActor = {
  id: actorId,
  email: "alpha@example.test",
  displayName: "Alpha Admin",
  globalRole: null,
  disabled: false,
  memberships: [alphaMembership],
};
const alphaManagement = createInstitutionManagementContext(
  {
    actor: alphaActor,
    membership: alphaMembership,
  },
  "alpha",
);

type ConnectionFixture = ReturnType<typeof connection>;
type ToolFixture = ReturnType<typeof tool>;

function connection(
  id: string,
  ownerScope: "platform" | "institution",
  institutionId: string | null,
) {
  return {
    id,
    name: `${ownerScope}-${id.at(-1)}`,
    endpoint: `https://${id.at(-1)}.example.test/mcp`,
    owner_scope: ownerScope,
    institution_id: institutionId,
    reference_adapter: false,
    auth_type: "none" as const,
    encrypted_credential: null,
    credential_iv: null,
    credential_tag: null,
    status: "healthy" as const,
    health_metadata: {},
    discovery_revision: 2,
    last_checked_at: "2026-08-05T00:00:00.000Z",
  };
}

function tool(id: string, parent: ConnectionFixture) {
  return {
    id,
    name: "beta.search",
    qualified_name: "beta/beta.search",
    description: "Cari data beta",
    input_schema: { type: "object" },
    capability_metadata: { annotations: { readOnlyHint: true } },
    discovery_revision: 2,
    is_active: true,
    connection_id: parent.id,
    mcp_connections: parent,
  };
}

let connections: ConnectionFixture[];
let tools: ToolFixture[];

function queryBuilder(table: string) {
  const equals = new Map<string, unknown>();
  const nullColumns = new Set<string>();
  const inValues = new Map<string, unknown[]>();
  const resolveRows = () => {
    let rows: Array<Record<string, unknown>>;
    if (table === "mcp_connections") rows = connections;
    else if (table === "mcp_tools") rows = tools;
    else if (table === "institutions") {
      rows = [
        { id: alphaId, slug: "alpha", name: "Dinas Alpha", status: "active" },
        { id: betaId, slug: "beta", name: "Dinas Beta", status: "inactive" },
      ];
    } else rows = [];
    return rows.filter((row) => {
      for (const [column, value] of equals) {
        const key = column.includes(".") ? column.split(".").at(-1)! : column;
        const actual =
          key in row
            ? row[key]
            : (row.mcp_connections as Record<string, unknown> | undefined)?.[key];
        if (actual !== value) return false;
      }
      for (const column of nullColumns) {
        const key = column.includes(".") ? column.split(".").at(-1)! : column;
        const actual =
          key in row
            ? row[key]
            : (row.mcp_connections as Record<string, unknown> | undefined)?.[key];
        if (actual !== null) return false;
      }
      for (const [column, values] of inValues) {
        if (!values.includes(row[column])) return false;
      }
      return true;
    });
  };
  const result = () =>
    Promise.resolve({ data: resolveRows(), error: null, count: resolveRows().length });
  const builder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn((column: string, value: unknown) => {
      equals.set(column, value);
      return builder;
    }),
    is: vi.fn((column: string) => {
      nullColumns.add(column);
      return builder;
    }),
    in: vi.fn((column: string, values: unknown[]) => {
      inValues.set(column, values);
      return builder;
    }),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockImplementation(result),
    maybeSingle: vi.fn(async () => ({ data: resolveRows()[0] ?? null, error: null })),
    then: (onfulfilled: (value: unknown) => unknown, onrejected?: (reason: unknown) => unknown) =>
      result().then(onfulfilled, onrejected),
  };
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/mcp/gateway", () => ({
  checkMcpConnection: mocks.checkMcpConnection,
  discoverTools: mocks.discoverTools,
  callMcpTool: mocks.callMcpTool,
  callMcpToolForServerParsing: mocks.callMcpTool,
}));
vi.mock("@/lib/mcp/crypto", () => ({
  encryptCredential: mocks.encryptCredential,
  credentialKeyFromEnv: mocks.credentialKeyFromEnv,
  toPostgresBytea: mocks.toPostgresBytea,
  fromPostgresBytea: mocks.fromPostgresBytea,
}));
vi.mock("@/lib/mcp/endpoint-policy", () => ({
  validateMcpEndpoint: mocks.validateMcpEndpoint,
  mcpEndpointOptions: mocks.mcpEndpointOptions,
}));

import {
  checkConnection,
  deleteConnection,
  discoverConnectionTools,
  assertPpidAdapterToolNames,
  PPID_ADAPTER_TOOL_NAMES,
  getMcpConnectionDetail,
  saveConnection,
  setToolActive,
  testTool,
} from "@/lib/mcp/service";

describe("owner-aware MCP service", () => {
  beforeEach(() => {
    const platform = connection(platformConnectionId, "platform", null);
    const alpha = connection(alphaConnectionId, "institution", alphaId);
    const beta = connection(betaConnectionId, "institution", betaId);
    connections = [platform, alpha, beta];
    tools = [tool(betaToolId, beta)];
    vi.clearAllMocks();
    mocks.from.mockImplementation(queryBuilder);
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.fromPostgresBytea.mockImplementation((value: string) =>
      Buffer.from(value.slice(2), "hex"),
    );
    mocks.validateMcpEndpoint.mockImplementation(async (endpoint: string) => new URL(endpoint));
    mocks.mcpEndpointOptions.mockReturnValue({});
    mocks.checkMcpConnection.mockResolvedValue({
      status: "healthy",
      checkedAt: "2026-08-05T00:00:00.000Z",
      metadata: {},
    });
    mocks.discoverTools.mockResolvedValue([
      {
        name: "beta.search",
        description: "Cari data beta",
        inputSchema: { type: "object" },
        capabilityMetadata: {},
      },
    ]);
    mocks.callMcpTool.mockResolvedValue({ status: "success", retryable: false });
  });

  it("returns an inactive institution owner label to Platform without credentials", async () => {
    const detail = await getMcpConnectionDetail({
      management: platformManagement,
      connectionId: betaConnectionId,
    });

    expect(detail?.connection.owner).toEqual({
      ownerScope: "institution",
      institutionId: betaId,
      institutionSlug: "beta",
      institutionName: "Dinas Beta",
      institutionStatus: "inactive",
    });
    expect(JSON.stringify(detail)).not.toContain("encrypted_credential");
    expect(JSON.stringify(detail)).not.toContain("credential_iv");
    expect(detail?.tools[0]?.qualifiedName).toBe("beta/beta.search");
  });

  it("returns the same not-found shape for a foreign workspace detail", async () => {
    await expect(
      getMcpConnectionDetail({
        management: alphaManagement,
        connectionId: betaConnectionId,
      }),
    ).resolves.toBeNull();
  });

  it("derives create ownership from the trusted management create scope", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: platformConnectionId, error: null });

    await saveConnection({
      management: platformManagement,
      name: "Platform Search",
      endpoint: "https://platform.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    expect(mocks.rpc).toHaveBeenCalledWith(
      "create_mcp_connection",
      expect.objectContaining({
        p_actor_id: actorId,
        p_portal: "platform",
        p_context_institution_id: null,
        p_context_institution_slug: null,
        p_name: "Platform Search",
      }),
    );
    expect(mocks.rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_owner_scope");
    expect(mocks.rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_institution_id");
  });

  it("passes the workspace context IDs for an institution create", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: alphaConnectionId, error: null });

    await saveConnection({
      management: alphaManagement,
      name: "Alpha Search",
      endpoint: "https://alpha.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    expect(mocks.rpc).toHaveBeenCalledWith(
      "create_mcp_connection",
      expect.objectContaining({
        p_actor_id: actorId,
        p_portal: "workspace",
        p_context_institution_id: alphaId,
        p_context_institution_slug: "alpha",
      }),
    );
  });

  it("passes a trusted Platform institution target for a cross-owner create", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: alphaConnectionId, error: null });

    await saveConnection({
      management: platformManagement,
      targetScope: { kind: "institution", institutionId: alphaId, institutionSlug: "alpha" },
      name: "Alpha Search from Platform",
      endpoint: "https://alpha.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    expect(mocks.rpc).toHaveBeenCalledWith(
      "create_mcp_connection",
      expect.objectContaining({
        p_portal: "platform",
        p_context_institution_id: alphaId,
        p_context_institution_slug: "alpha",
      }),
    );
  });

  it("resolves the actual owner before a Platform cross-owner update", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: betaConnectionId, error: null });

    await saveConnection({
      management: platformManagement,
      id: betaConnectionId,
      name: "Beta Updated",
      endpoint: "https://beta.example.test/mcp",
      authType: "none",
      referenceAdapter: false,
    });

    expect(mocks.from).toHaveBeenCalledWith("mcp_connections");
    expect(mocks.rpc).toHaveBeenCalledWith(
      "update_mcp_connection",
      expect.objectContaining({
        p_actor_id: actorId,
        p_connection_id: betaConnectionId,
      }),
    );
    expect(mocks.rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_owner_scope");
  });

  it("fails closed before RPC when a workspace targets another owner", async () => {
    await expect(
      deleteConnection({
        management: alphaManagement,
        connectionId: betaConnectionId,
      }),
    ).rejects.toThrow("Koneksi MCP tidak ditemukan.");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("resolves owner and records health without caller-supplied owner arguments", async () => {
    await checkConnection({ management: platformManagement, connectionId: betaConnectionId });

    expect(mocks.checkMcpConnection).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "record_mcp_health",
      expect.objectContaining({
        p_actor_id: actorId,
        p_connection_id: betaConnectionId,
        p_status: "healthy",
      }),
    );
    expect(mocks.rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_owner_scope");
  });

  it("throws not-found for a missing connection before health RPC", async () => {
    connections = [];
    await expect(
      checkConnection({
        management: platformManagement,
        connectionId: betaConnectionId,
      }),
    ).rejects.toThrow("Koneksi MCP tidak ditemukan.");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("preserves the last discovery when remote discovery fails", async () => {
    mocks.discoverTools.mockRejectedValueOnce(new Error("remote unavailable"));

    await expect(
      discoverConnectionTools({
        management: platformManagement,
        connectionId: betaConnectionId,
      }),
    ).rejects.toThrow("remote unavailable");
    expect(mocks.rpc).not.toHaveBeenCalledWith("replace_mcp_discovery", expect.anything());
  });

  it("replaces discovery with the connection owner resolved", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: 3, error: null });

    const result = await discoverConnectionTools({
      management: platformManagement,
      connectionId: betaConnectionId,
    });

    expect(result).toEqual({ revision: 3, toolCount: 1 });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "replace_mcp_discovery",
      expect.objectContaining({
        p_actor_id: actorId,
        p_connection_id: betaConnectionId,
      }),
    );
    expect(mocks.rpc.mock.calls[0]?.[1]).not.toHaveProperty("p_owner_scope");
  });

  it("rejects an invalid PPID catalog before the discovery persistence RPC", async () => {
    mocks.discoverTools.mockResolvedValue([
      ...PPID_ADAPTER_TOOL_NAMES.map((name) => ({
        name: name === "ppid.search_public_information" ? "ppid.unknown" : name,
        description: "",
        inputSchema: {},
        capabilityMetadata: {},
      })),
    ]);

    await expect(
      discoverConnectionTools(
        { management: platformManagement, connectionId: betaConnectionId },
        { validateTools: assertPpidAdapterToolNames },
      ),
    ).rejects.toThrow("PPID Adapter discovery catalog is not the expected eight-tool catalog.");
    expect(mocks.rpc).not.toHaveBeenCalledWith("replace_mcp_discovery", expect.anything());
  });

  it("resolves owner before tool activation, testing, and deletion", async () => {
    await setToolActive({
      management: platformManagement,
      connectionId: betaConnectionId,
      toolId: betaToolId,
      active: false,
    });
    await testTool({
      management: platformManagement,
      toolId: betaToolId,
      input: {},
    });
    await deleteConnection({ management: platformManagement, connectionId: betaConnectionId });

    expect(mocks.rpc).toHaveBeenCalledWith(
      "set_mcp_tool_active",
      expect.objectContaining({
        p_connection_id: betaConnectionId,
        p_tool_id: betaToolId,
      }),
    );
    expect(mocks.callMcpTool).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("delete_mcp_connection", {
      p_actor_id: actorId,
      p_connection_id: betaConnectionId,
    });
  });

  it("fails closed on an ambiguous remote owner shape", async () => {
    const ambiguous = connection(betaConnectionId, "institution", null);
    connections = [connection(platformConnectionId, "platform", null), ambiguous];

    await expect(
      checkConnection({
        management: platformManagement,
        connectionId: betaConnectionId,
      }),
    ).rejects.toThrow("Koneksi MCP tidak ditemukan.");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
