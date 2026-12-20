import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { createPpidMcpServer } from "../../src/ppid/server.js";
import {
  PPID_INFORMATION_REVIEW_METADATA,
  PPID_INFORMATION_SKILL_URI,
  PPID_OBJECTION_REVIEW_METADATA,
  PPID_OBJECTION_SKILL_URI,
  PPID_SKILLS,
  PPID_STATUS_SKILL_URI,
} from "../../src/ppid/skill.js";
import { PpidClient } from "../../src/ppid/client.js";

function mockClient() {
  const client = new PpidClient({ baseUrl: "http://localhost:8000", token: "test-token" });
  const ready = vi.spyOn(client, "ready").mockResolvedValue(true);
  const validate = vi
    .spyOn(client, "validate")
    .mockResolvedValue({ valid: true, missing_fields: [] });
  const create = vi
    .spyOn(client, "create")
    .mockResolvedValue({ status: "submitted", ticket_number: "PPID-1" });
  const createWithDocuments = vi
    .spyOn(client, "createWithDocuments")
    .mockResolvedValue({ status: "submitted", ticket_number: "PPID-1" });
  const validateObjection = vi
    .spyOn(client, "validateObjection")
    .mockResolvedValue({ valid: true, missing_fields: [] });
  const createObjection = vi
    .spyOn(client, "createObjection")
    .mockResolvedValue({ status: "submitted", ticket_number: "OBJ-1" });
  const createObjectionWithDocuments = vi
    .spyOn(client, "createObjectionWithDocuments")
    .mockResolvedValue({ status: "submitted", ticket_number: "OBJ-1" });
  const lookup = vi.spyOn(client, "lookup").mockResolvedValue({
    items: [],
    server_now: "2024-01-01T00:00:00Z",
    page: 1,
    page_size: 5,
    total_items: 0,
    total_pages: 0,
  });
  const reconcile = vi.spyOn(client, "reconcile").mockResolvedValue([]);
  return {
    client,
    ready,
    validate,
    create,
    createWithDocuments,
    validateObjection,
    createObjection,
    createObjectionWithDocuments,
    lookup,
    reconcile,
  };
}

async function connected(client: PpidClient) {
  const server = createPpidMcpServer(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "ppid-readiness-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await mcp.connect(clientTransport);
  return { mcp, server };
}

describe("PPID readiness skills", () => {
  it("publishes three target skills without the retired public information skill", () => {
    expect(PPID_SKILLS.map((skill) => skill.uri)).toEqual([
      PPID_INFORMATION_SKILL_URI,
      PPID_OBJECTION_SKILL_URI,
      PPID_STATUS_SKILL_URI,
    ]);
    expect(PPID_SKILLS.map((skill) => skill.name)).toEqual([
      "Permohonan Informasi",
      "Keberatan Informasi",
      "Status PPID",
    ]);
    expect(PPID_SKILLS.some((skill) => skill.uri.includes("informasi-publik"))).toBe(false);
    expect(
      PPID_SKILLS.every(
        (skill) => !skill.resources.some((resource) => resource.path.includes("pencarian-arsip")),
      ),
    ).toBe(true);
    const information = PPID_SKILLS.find((skill) => skill.uri === PPID_INFORMATION_SKILL_URI);
    expect(information?.instructions).toContain("knowledge_search");
    expect(information?.description).toContain("informasi publik");
  });

  it("describes archived-document lookup through knowledge instead of a separate skill", () => {
    const information = PPID_SKILLS.find((skill) => skill.uri === PPID_INFORMATION_SKILL_URI);
    const reference = information?.resources[0]?.content ?? "";
    for (const text of [information?.instructions ?? "", reference]) {
      expect(text).not.toContain("layanan informasi publik yang terpisah");
      expect(text).not.toContain("pencarian arsip publik");
      expect(text).not.toContain("search_public_information");
      expect(text).not.toContain("get_service_statistics");
    }
    expect(reference).toContain("alur pengetahuan");
    expect(reference).toContain("layanan tersedia di katalog");
  });

  it("shows KTP as required and TOR as optional in the information review", () => {
    expect(PPID_INFORMATION_REVIEW_METADATA.documents).toEqual([
      { fieldKey: "ktp", label: "Identitas pemohon", required: true },
      { fieldKey: "tor", label: "TOR", required: false },
    ]);
    expect(PPID_OBJECTION_REVIEW_METADATA.documents.map((document) => document.required)).toEqual([
      false,
      false,
    ]);
  });

  it("binds every read and submission tool to the correct skill URI", async () => {
    const { mcp, server } = await connected(mockClient().client);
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
      expect(byName.get("ppid.create_objection")?._meta?.["gov.gemastik/reconcileTool"]).toBe(
        "ppid.reconcile_information_request",
      );
      expect(byName.get("ppid.lookup_status")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_STATUS_SKILL_URI,
      );
      expect(byName.get("ppid.open_information_form")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_INFORMATION_SKILL_URI,
      );
      expect(byName.get("ppid.open_objection_form")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_OBJECTION_SKILL_URI,
      );
      expect(byName.get("ppid.open_status")?._meta?.["gov.gemastik/skillUri"]).toBe(
        PPID_STATUS_SKILL_URI,
      );
      expect(byName.has("ppid.search_public_information")).toBe(false);
      expect(byName.has("ppid.get_service_statistics")).toBe(false);
      expect(byName.has("ppid.open_public_information")).toBe(false);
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
    const mocked = mockClient();
    const { mcp, server } = await connected(mocked.client);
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
          idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
        },
      });
      expect(result.isError).not.toBe(true);
      expect(mocked.validateObjection).toHaveBeenCalledTimes(1);
      expect(mocked.createObjection).toHaveBeenCalledTimes(1);
      expect(mocked.createObjectionWithDocuments).not.toHaveBeenCalled();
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
