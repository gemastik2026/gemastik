import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { SERVICE_CATALOG } from "../../api/src/integration/catalog.js";
import {
  DUKCAPIL_CONFIG,
  createInstitutionMcpServer,
  type InstitutionClient,
} from "../src/institution/server.js";
import {
  buildInstitutionSkills,
  serviceSkillUri,
  statusSkillUri,
  type InstitutionService,
} from "../src/institution/skill.js";

function mockClient(): InstitutionClient {
  return {
    ready: vi.fn().mockResolvedValue(true),
    reconcile: vi.fn().mockResolvedValue({ found: false, status: "unknown", ticket_number: null }),
    listServices: vi.fn().mockResolvedValue([]),
    getRequirements: vi.fn().mockResolvedValue({}),
    validate: vi
      .fn()
      .mockResolvedValue({ valid: true, missing_fields: [], missing_documents: [], issues: [] }),
    submit: vi.fn().mockResolvedValue({ status: "submitted", ticket_number: "DUK-1" }),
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
  const server = createInstitutionMcpServer(mockClient(), DUKCAPIL_CONFIG);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "dukcapil-skills-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe("Dukcapil service skills", () => {
  it("publishes one application skill per service plus a read-only status skill", () => {
    const skills = buildInstitutionSkills(DUKCAPIL_CONFIG);
    expect(skills.map((skill) => skill.name)).toEqual([
      "KTP Elektronik",
      "Akta Kelahiran",
      "Pindah Domisili",
      "Status Pengajuan Dukcapil",
    ]);
    expect(skills.map((skill) => skill.uri)).toEqual([
      "skill://dukcapil/ktp-elektronik/SKILL.md",
      "skill://dukcapil/akta-kelahiran/SKILL.md",
      "skill://dukcapil/pindah-domisili/SKILL.md",
      "skill://dukcapil/status-dukcapil/SKILL.md",
    ]);
    for (const skill of skills) {
      expect(skill.resources).toHaveLength(1);
      expect(skill.resources[0]?.path).toMatch(/^references\//);
      expect(skill.digest).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(skills.at(-1)?.kind).toBe("status");
  });

  it("keeps field labels, values, and document policy equal to the API catalogue", () => {
    const skills = buildInstitutionSkills(DUKCAPIL_CONFIG);
    for (const service of SERVICE_CATALOG) {
      const configured = DUKCAPIL_CONFIG.services.find(
        (candidate) => candidate.code === service.code,
      ) as InstitutionService;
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
      expect(skills.some((skill) => skill.uri.endsWith(`/${configured.slug}/SKILL.md`))).toBe(true);
    }
  });

  it("binds validators, submissions, and status to the owning skill URI", async () => {
    const { client, server } = await connected();
    try {
      const tools = await client.listTools();
      const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
      expect(byName.get("dukcapil.validate_e_ktp")?._meta?.["gov.gemastik/skillUri"]).toBe(
        serviceSkillUri(
          DUKCAPIL_CONFIG,
          DUKCAPIL_CONFIG.services.find((service) => service.code === "e_ktp")!,
        ),
      );
      expect(byName.get("dukcapil.submit_e_ktp")?._meta?.["gov.gemastik/skillUri"]).toBe(
        "skill://dukcapil/ktp-elektronik/SKILL.md",
      );
      expect(byName.get("dukcapil.get_application_status")?._meta?.["gov.gemastik/skillUri"]).toBe(
        statusSkillUri(DUKCAPIL_CONFIG),
      );
      // Shared read tools intentionally have no skill URI so every active
      // service on this connection can use them.
      expect(
        byName.get("dukcapil.list_services")?._meta?.["gov.gemastik/skillUri"],
      ).toBeUndefined();
      expect(
        byName.get("dukcapil.get_requirements")?._meta?.["gov.gemastik/skillUri"],
      ).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("serves the same KTP guide through skills/get, resources, and the catalogue", async () => {
    const { client, server } = await connected();
    try {
      const request = client.request.bind(client) as unknown as (
        request: unknown,
        schema: unknown,
      ) => Promise<{
        skills: Array<{ uri: string; name: string; digest: string }>;
      }>;
      const z = await import("zod");
      const page = await request(
        { method: "skills/list", params: {} },
        z.object({
          skills: z.array(z.object({ uri: z.string(), name: z.string(), digest: z.string() })),
        }),
      );
      const ktp = page.skills.find(
        (skill) => skill.uri === "skill://dukcapil/ktp-elektronik/SKILL.md",
      );
      expect(ktp?.name).toBe("KTP Elektronik");
      expect(ktp?.digest).toMatch(/^[0-9a-f]{64}$/);
      const contents = await client.readResource({ uri: ktp!.uri });
      const text = (contents.contents[0] as { text?: string }).text ?? "";
      expect(text).toContain("KTP saya hilang");
      expect(text).toContain("tool persiapan pengajuan yang disediakan platform");
      expect(text).toContain("Jangan memanggil tool pengiriman MCP secara langsung");
      expect(text).toContain("mengecek status");
      const reference = await client.readResource({
        uri: "skill://dukcapil/ktp-elektronik/references/ktp-elektronik.md",
      });
      expect((reference.contents[0] as { text?: string }).text).toContain("Panduan pilihan");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
