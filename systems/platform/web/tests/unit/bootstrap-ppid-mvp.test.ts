import { describe, expect, it, vi } from "vitest";
import { buildPpidMvpBootstrap } from "@/scripts/bootstrap-ppid-mvp";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { PpidAdapterSyncPorts } from "@/lib/mcp/service";

it("buildPpidMvpBootstrap defines the three canonical PPID packages", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const result = buildPpidMvpBootstrap(ids);
  expect(result.agent).toMatchObject({
    name: "PPID Agent",
  });
  expect(result.skills).toHaveLength(3);
  expect(result.skills.map((skill) => skill.name)).toEqual([
    "Permohonan Informasi Publik",
    "Pelacakan Status Permohonan",
    "Pengajuan Keberatan",
  ]);
  expect(result.skills.map((skill) => ({
    name: skill.name,
    operations: skill.instructions.match(/ppid\.[a-z_]+/g),
    requiredFields: skill.fields.filter((field) => field.required).map((field) => field.fieldKey),
  }))).toEqual([
    {
      name: "Permohonan Informasi Publik",
      operations: ["ppid.validate_information_request", "ppid.create_information_request"],
      requiredFields: [
        "nama_lengkap", "nik", "alamat", "pekerjaan", "no_telpon", "email",
        "rincian_informasi", "tujuan_penggunaan", "cara_memperoleh", "cara_mendapatkan_salinan",
      ],
    },
    {
      name: "Pelacakan Status Permohonan",
      operations: ["ppid.lookup_status", "ppid.reconcile_information_request"],
      requiredFields: ["ticket_number"],
    },
    {
      name: "Pengajuan Keberatan",
      operations: ["ppid.lookup_status", "ppid.create_objection"],
      requiredFields: [
        "nomor_permohonan", "nama_lengkap", "email", "alamat", "no_telpon",
        "jenis_keberatan", "alasan_keberatan", "kasus_posisi",
      ],
    },
  ]);
  expect(result.scenarios).toHaveLength(1);
  expect(result.knowledgeSources).toHaveLength(1);
  expect(result.mcpConnection).toBeDefined();
  expect(result.packages.map((pkg) => ({
    name: pkg.name,
    paths: pkg.files.map((file) => file.path),
    toolReference: pkg.files.find((file) => file.path === "references/data-dan-tool.md")?.text,
  }))).toEqual([
    expect.objectContaining({
      name: "Permohonan Informasi Publik",
      paths: ["SKILL.md", "references/alur-layanan.md", "references/data-dan-tool.md"],
      toolReference: expect.stringContaining("ppid.create_information_request"),
    }),
    expect.objectContaining({
      name: "Pelacakan Status Permohonan",
      paths: ["SKILL.md", "references/alur-layanan.md", "references/data-dan-tool.md"],
      toolReference: expect.stringContaining("ppid.reconcile_information_request"),
    }),
    expect.objectContaining({
      name: "Pengajuan Keberatan",
      paths: ["SKILL.md", "references/alur-layanan.md", "references/data-dan-tool.md"],
      toolReference: expect.stringContaining("ppid.create_objection"),
    }),
  ]);
});

it("buildPpidMvpBootstrap attaches unique package drafts to the global agent", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const first = buildPpidMvpBootstrap(ids);
  const second = buildPpidMvpBootstrap(ids);
  expect(first.agent.id).toBe(GLOBAL_AGENT_ID);
  expect(second.agent.id).toBe(GLOBAL_AGENT_ID);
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
      scope: {
        kind: "institution",
        institutionId,
        institutionSlug: "ppid",
      },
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
