import { describe, expect, it, vi } from "vitest";
import { buildPpidMvpDraft } from "@/scripts/bootstrap-ppid-mvp";
import type { PpidAdapterSyncPorts } from "@/lib/mcp/service";

it("buildPpidMvpDraft produces the expected contract shape", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const draft = buildPpidMvpDraft(ids);
  expect(draft).toMatchObject({
    name: "PPID Agent",
    skills: [
      expect.objectContaining({
        name: "Pelacakan Status",
        intentExamples: expect.arrayContaining(["Saya ingin mengecek status permohonan"]),
        fields: [expect.objectContaining({ fieldKey: "identifier" })],
      }),
      expect.objectContaining({
        name: "Permohonan Informasi",
        intentExamples: expect.arrayContaining(["Saya ingin informasi umum tentang PPID"]),
        fields: expect.arrayContaining([
          expect.objectContaining({ fieldKey: "nama_lengkap", fieldType: "text" }),
          expect.objectContaining({ fieldKey: "nik", fieldType: "text" }),
          expect.objectContaining({ fieldKey: "alamat", fieldType: "textarea" }),
          expect.objectContaining({ fieldKey: "pekerjaan", fieldType: "text" }),
          expect.objectContaining({ fieldKey: "no_telpon", fieldType: "phone" }),
          expect.objectContaining({ fieldKey: "email", fieldType: "email" }),
          expect.objectContaining({ fieldKey: "rincian_informasi", fieldType: "textarea" }),
          expect.objectContaining({ fieldKey: "tujuan_penggunaan", fieldType: "textarea" }),
          expect.objectContaining({ fieldKey: "cara_memperoleh", fieldType: "select" }),
          expect.objectContaining({ fieldKey: "cara_mendapatkan_salinan", fieldType: "select" }),
        ]),
      }),
    ],
    runtime: expect.objectContaining({
      accessPolicies: expect.arrayContaining([
        expect.objectContaining({ operation: "ppid.lookup_status", lookupKeys: ["ticket_number", "nik"] }),
        expect.objectContaining({ operation: "ppid.create_information_request", fallback: "staff_handoff" }),
      ]),
    }),
  });
});

it("buildPpidMvpDraft generates unique IDs each call", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const first = buildPpidMvpDraft(ids);
  const second = buildPpidMvpDraft(ids);
  expect(first.id).not.toBe(second.id);
  expect(first.skills[0].id).not.toBe(second.skills[0].id);
});

it("buildPpidMvpDraft includes all four PPID access policies", () => {
  const ids = {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    ppidAdapterConnectionId: crypto.randomUUID(),
  };
  const draft = buildPpidMvpDraft(ids);
  const operations = draft.runtime!.accessPolicies.map((p) => p.operation);
  expect(operations).toContain("ppid.lookup_status");
  expect(operations).toContain("ppid.validate_information_request");
  expect(operations).toContain("ppid.create_information_request");
  expect(operations).toContain("ppid.reconcile_information_request");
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
