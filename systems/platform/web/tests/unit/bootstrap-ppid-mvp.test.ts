import { describe, expect, it, vi } from "vitest";
import { buildPpidMvpBootstrap } from "@/scripts/bootstrap-ppid-mvp";
import type { PpidAdapterSyncPorts } from "@/lib/mcp/service";

it("buildPpidMvpBootstrap produces the expected contract shape", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const result = buildPpidMvpBootstrap(ids);
  expect(result.agent).toMatchObject({
    name: "PPID Agent",
  });
  expect(result.skills).toHaveLength(2);
  expect(result.skills[0]).toMatchObject({
    name: "Pelacakan Status",
    intentExamples: expect.arrayContaining(["Saya ingin mengecek status permohonan"]),
  });
  expect(result.skills[1]).toMatchObject({
    name: "Permohonan Informasi",
  });
  expect(result.scenarios).toHaveLength(1);
  expect(result.knowledgeSources).toHaveLength(1);
  expect(result.mcpConnection).toBeDefined();
});

it("buildPpidMvpBootstrap generates unique IDs each call", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const first = buildPpidMvpBootstrap(ids);
  const second = buildPpidMvpBootstrap(ids);
  expect(first.agent.id).not.toBe(second.agent.id);
  expect(first.skills[0].id).not.toBe(second.skills[0].id);
});

describe("syncPpidAdapterConnection", () => {
  const actorId = "00000000-0000-4000-8000-000000000701";
  const institutionId = "00000000-0000-4000-8000-000000000702";
  const existingConnectionId = "00000000-0000-4000-8000-000000000703";

  it("updates an existing connection through ports and returns discovery info", async () => {
    const { syncPpidAdapterConnection } = await import("@/lib/mcp/service");
    const ports: PpidAdapterSyncPorts = {
      findExisting: vi.fn().mockResolvedValue({ id: existingConnectionId }),
      saveConnection: vi.fn().mockResolvedValue({ id: existingConnectionId }),
      checkConnection: vi.fn().mockResolvedValue({
        status: "healthy",
        checkedAt: new Date().toISOString(),
        metadata: {},
      }),
      discoverConnectionTools: vi.fn().mockResolvedValue({ revision: 4, toolCount: 7 }),
      loadActiveTools: vi.fn().mockResolvedValue([
        { id: crypto.randomUUID(), name: "ppid.lookup_status" },
        { id: crypto.randomUUID(), name: "ppid.validate_information_request" },
        { id: crypto.randomUUID(), name: "ppid.create_information_request" },
        { id: crypto.randomUUID(), name: "ppid.reconcile_information_request" },
        { id: crypto.randomUUID(), name: "ppid.extra_tool_a" },
        { id: crypto.randomUUID(), name: "ppid.extra_tool_b" },
        { id: crypto.randomUUID(), name: "ppid.extra_tool_c" },
      ]),
    };

    const result = await syncPpidAdapterConnection({
      actorId,
      institutionId,
      endpoint: "http://ppid-mcp-server:8001/mcp",
      bearerToken: "n".repeat(32),
    }, ports);

    expect(ports.saveConnection).toHaveBeenCalledWith(expect.objectContaining({
      id: existingConnectionId,
      name: "PPID Adapter",
      endpoint: "http://ppid-mcp-server:8001/mcp",
      authType: "bearer_token",
      bearerToken: "n".repeat(32),
      referenceAdapter: false,
    }));
    expect(ports.checkConnection).toHaveBeenCalled();
    expect(ports.discoverConnectionTools).toHaveBeenCalledAfter(ports.checkConnection as ReturnType<typeof vi.fn>);
    expect(result.revision).toBe(4);
    expect(Object.keys(result.toolsByName)).toHaveLength(7);
  });
});
