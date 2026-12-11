import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createPpidMcpServer } from "../../src/ppid/server.js";
import {
  PPID_INFORMATION_REVIEW_METADATA,
  PPID_INFORMATION_SKILL_URI,
  PPID_OBJECTION_REVIEW_METADATA,
  PPID_OBJECTION_SKILL_URI,
  PPID_PUBLIC_INFORMATION_SKILL_URI,
  PPID_SKILLS,
  PPID_STATUS_SKILL_URI,
} from "../../src/ppid/skill.js";
import type { PpidClient } from "../../src/ppid/client.js";
import type { PpidContractValidators } from "../../src/ppid/contracts.js";

const contracts: PpidContractValidators = {
  operationIds: () => [],
  toolNames: () => [],
  assertIntegrationRequest: () => {},
  assertIntegrationResponse: () => {},
  assertMcpOutput: () => {},
};

function mockClient(overrides: Partial<PpidClient> = {}): PpidClient {
  return {
    ready: vi.fn().mockResolvedValue(true),
    validate: vi.fn().mockResolvedValue({ valid: true }),
    create: vi.fn().mockResolvedValue({ status: "submitted", ticket_number: "PPID-1" }),
    createWithDocuments: vi
      .fn()
      .mockResolvedValue({ status: "submitted", ticket_number: "PPID-1" }),
    validateObjection: vi.fn().mockResolvedValue({ valid: true }),
    createObjection: vi.fn().mockResolvedValue({ status: "submitted", ticket_number: "OBJ-1" }),
    createObjectionWithDocuments: vi
      .fn()
      .mockResolvedValue({ status: "submitted", ticket_number: "OBJ-1" }),
    lookup: vi.fn().mockResolvedValue({
      items: [],
      page: 1,
      page_size: 5,
      total_items: 0,
      total_pages: 0,
    }),
    searchPublicInformation: vi.fn().mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 10,
      years: [],
    }),
    getServiceStatistics: vi.fn().mockResolvedValue({
      information_requests: { total: 0, pending: 0, approved: 0, rejected: 0 },
      objections: { total: 0, pending: 0, responded: 0 },
    }),
    reconcile: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as PpidClient;
}

async function connected(client: PpidClient) {
  const server = createPpidMcpServer(client, contracts);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "ppid-readiness-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await mcp.connect(clientTransport);
  return { mcp, server };
}

describe("PPID readiness skills", () => {
  it("publishes four target skills, including read-only archive and status", () => {
    expect(PPID_SKILLS.map((skill) => skill.uri)).toEqual([
      PPID_INFORMATION_SKILL_URI,
      PPID_OBJECTION_SKILL_URI,
      PPID_PUBLIC_INFORMATION_SKILL_URI,
      PPID_STATUS_SKILL_URI,
    ]);
    expect(PPID_SKILLS.map((skill) => skill.name)).toEqual([
      "Permohonan Informasi",
      "Keberatan Informasi",
      "Informasi Publik",
      "Status PPID",
    ]);
  });

  it("shows KTP as required and TOR as optional in the information review", () => {
    expect(PPID_INFORMATION_REVIEW_METADATA.documents).toEqual([
      { fieldKey: "ktp", label: "Identitas pemohon", required: true },
      { fieldKey: "tor", label: "TOR (opsional)", required: false },
    ]);
    expect(PPID_OBJECTION_REVIEW_METADATA.documents.every((document) => !document.required)).toBe(
      true,
    );
  });

  it("binds every read and submission tool to the correct skill URI", async () => {
    const { mcp, server } = await connected(mockClient());
    try {
      const tools = await mcp.listTools();
      const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
      expect(
        byName.get("ppid.validate_information_request")?._meta?.["gov.gemastik/skillUri"],
      ).toBe(PPID_INFORMATION_SKILL_URI);
      expect(byName.get("ppid.create_information_request")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_INFORMATION_SKILL_URI,
      );
      expect(byName.get("ppid.validate_objection")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_OBJECTION_SKILL_URI,
      );
      expect(
        byName.get("ppid.create_objection")?._meta?.["gov.gemastik/reconcileTool"],
      ).toBeUndefined();
      expect(byName.get("ppid.lookup_status")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_STATUS_SKILL_URI,
      );
      expect(byName.get("ppid.search_public_information")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_PUBLIC_INFORMATION_SKILL_URI,
      );
      expect(byName.get("ppid.get_service_statistics")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_PUBLIC_INFORMATION_SKILL_URI,
      );
      expect(
        byName.get("ppid.reconcile_information_request")?._meta?.["gov.gemastik/skillUri"],
      ).toEqual([PPID_INFORMATION_SKILL_URI, PPID_OBJECTION_SKILL_URI]);
      expect(
        byName.get("ppid.reconcile_information_request")?._meta?.["gov.gemastik/operationRole"],
      ).toBe("reconciliation");
    } finally {
      await mcp.close();
      await server.close();
    }
  });

  it("lets an objection reach review without attachments", async () => {
    const client = mockClient();
    const { mcp, server } = await connected(client);
    try {
      const result = await mcp.callTool({
        name: "ppid.create_objection",
        arguments: {
          nomor_permohonan: "PPID-REQ-0001",
          nama_lengkap: "Siti Aminah",
          email: "siti@example.test",
          alamat: "Jalan Contoh 1, Bojonegoro",
          no_telpon: "08123456789",
          jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
          alasan_keberatan: "Permohonan tidak ditanggapi dalam batas waktu.",
          kasus_posisi: "Permohonan diajukan dan tidak ada tanggapan sampai sekarang.",
          idempotency_key: "00000000-0000-4000-8000-000000000096",
        },
      });
      expect(result.isError).not.toBe(true);
      expect(client.validateObjection).toHaveBeenCalledTimes(1);
      expect(client.createObjection).toHaveBeenCalledTimes(1);
      expect(client.createObjectionWithDocuments).not.toHaveBeenCalled();
    } finally {
      await mcp.close();
      await server.close();
    }
  });

  it("never mentions parent evidence as objection proof", () => {
    const objection = PPID_SKILLS.find((skill) => skill.uri === PPID_OBJECTION_SKILL_URI);
    const status = PPID_SKILLS.find((skill) => skill.uri === PPID_STATUS_SKILL_URI);
    expect(objection?.instructions).toContain("Jangan memakai bukti\n   permohonan induk");
    expect(status?.instructions).toContain("parent_ticket_number");
  });
});
