import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { SERVICE_CATALOG } from "../../api/src/applications/domain.js";
import {
  DPMPTSP_CONFIG,
  createInstitutionMcpServer,
  type InstitutionClient,
} from "../src/institution/server.js";
import {
  buildInstitutionSkills,
  serviceSkillUri,
  statusSkillUri,
  type InstitutionService,
} from "../src/institution/skill.js";

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function mockClient(): InstitutionClient {
  return {
    ready: vi.fn().mockResolvedValue(true),
    reconcile: vi.fn().mockResolvedValue({ found: false, status: "unknown", ticket_number: null }),
    listServices: vi.fn().mockResolvedValue([]),
    getRequirements: vi.fn().mockResolvedValue({}),
    validate: vi
      .fn()
      .mockResolvedValue({ valid: true, missing_fields: [], missing_documents: [], issues: [] }),
    submit: vi.fn().mockResolvedValue({ status: "submitted", ticket_number: "DPM-1" }),
    status: vi.fn().mockResolvedValue({
      items: [],
      page: 1,
      page_size: 5,
      total_items: 0,
      total_pages: 0,
    }),
  };
}

async function connected() {
  const server = createInstitutionMcpServer(mockClient(), DPMPTSP_CONFIG);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "dpmptsp-skills-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe("DPMPTSP service skills", () => {
  it("publishes three application skills plus a status skill", () => {
    const skills = buildInstitutionSkills(DPMPTSP_CONFIG);
    expect(skills.map((skill) => skill.name)).toEqual([
      "Rekomendasi Penelitian",
      "Izin Reklame",
      "Izin Tenaga Kesehatan",
      "Status Pengajuan DPMPTSP",
    ]);
    expect(skills.map((skill) => skill.uri)).toEqual([
      "skill://dpmptsp/rekomendasi-penelitian/SKILL.md",
      "skill://dpmptsp/izin-reklame/SKILL.md",
      "skill://dpmptsp/izin-tenaga-kesehatan/SKILL.md",
      "skill://dpmptsp/status-dpmptsp/SKILL.md",
    ]);
  });

  it("keeps fields, select values, and documents equal to the API catalogue", () => {
    for (const service of SERVICE_CATALOG) {
      const configured: InstitutionService = requiredValue(
        DPMPTSP_CONFIG.services.find((candidate) => candidate.code === service.code),
      );
      expect(configured.fields.map((field) => field.key)).toEqual(
        service.fields.map((field) => field.key),
      );
      expect(configured.fields.map((field) => field.label)).toEqual(
        service.fields.map((field) => field.label),
      );
      expect(configured.fields.map((field) => field.options ?? [])).toEqual(
        service.fields.map((field) => field.options ?? []),
      );
      expect(
        configured.documents.map((document) => ({
          fieldKey: document.fieldKey,
          required: document.required,
          format: [...document.format],
          maxBytes: document.maxBytes,
        })),
      ).toEqual(
        service.documents.map((document) => ({
          fieldKey: document.field_key,
          required: document.required,
          format: document.mime_types.map((mime) =>
            mime === "application/pdf" ? "pdf" : mime === "image/jpeg" ? "jpeg" : "png",
          ),
          maxBytes: document.max_bytes,
        })),
      );
    }
  });

  it("binds each validator and submission to its own skill", async () => {
    const { client, server } = await connected();
    try {
      const tools = await client.listTools();
      const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
      for (const service of DPMPTSP_CONFIG.services) {
        const uri = serviceSkillUri(DPMPTSP_CONFIG, service);
        expect(
          byName.get(`dpmptsp.validate_${service.code}`)?._meta?.["gov.gemastik/skillUri"],
        ).toBe(uri);
        expect(byName.get(`dpmptsp.submit_${service.code}`)?._meta?.["gov.gemastik/skillUri"]).toBe(
          uri,
        );
      }
      expect(byName.get("dpmptsp.get_application_status")?._meta?.["gov.gemastik/skillUri"]).toBe(
        statusSkillUri(DPMPTSP_CONFIG),
      );
      expect(byName.get("dpmptsp.list_services")?._meta?.["gov.gemastik/skillUri"]).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("explains the external health-worker stage and ticket meaning", () => {
    const health = buildInstitutionSkills(DPMPTSP_CONFIG).find(
      (skill) => skill.uri === "skill://dpmptsp/izin-tenaga-kesehatan/SKILL.md",
    );
    expect(health?.instructions).toContain("Tahap eksternal");
    expect(health?.instructions).toContain("tidak mengklaim tahap eksternal berhasil");
    expect(health?.instructions).toContain("bidan");
    expect(health?.resources[0]?.content).toContain("tiket");
  });
});
