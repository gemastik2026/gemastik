import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { createPpidMcpServer } from "../../src/ppid/server.js";
import { PPID_INFORMATION_REVIEW_METADATA, PPID_SKILLS } from "../../src/ppid/skill.js";
import type { PpidClient } from "../../src/ppid/client.js";

async function connect() {
  const server = createPpidMcpServer({} as PpidClient);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "ppid-skill-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe("PPID skills over MCP", () => {
  const retiredSkillUri = "skill://ppid/informasi-publik/SKILL.md";
  const retiredReferenceUri = "skill://ppid/informasi-publik/references/pencarian-arsip.md";

  it("publishes three skill resources and the 2026 skills/list contract", async () => {
    const { client, server } = await connect();
    try {
      const resources = await client.listResources();
      const uris = resources.resources.map((resource) => resource.uri);
      expect(PPID_SKILLS).toHaveLength(3);
      expect(PPID_SKILLS.map((skill) => skill.name)).toEqual([
        "Permohonan Informasi",
        "Keberatan Informasi",
        "Status PPID",
      ]);
      expect(PPID_SKILLS.map((skill) => skill.uri)).toEqual([
        "skill://ppid/permohonan-informasi/SKILL.md",
        "skill://ppid/keberatan-informasi/SKILL.md",
        "skill://ppid/status-ppid/SKILL.md",
      ]);
      for (const skill of PPID_SKILLS) {
        expect(uris).toContain(skill.uri);
        for (const reference of skill.resources) {
          expect(uris).toContain(reference.uri);
        }
      }
      expect(uris).not.toContain(retiredSkillUri);
      expect(uris).not.toContain(retiredReferenceUri);
      expect(uris).not.toContain("ui://ppid/informasi-publik.html");

      const request = client.request.bind(client) as unknown as (
        request: unknown,
        schema: unknown,
      ) => Promise<{ skills: Array<{ uri: string; digest: string; publicMetadata: unknown }> }>;
      const page = await request(
        { method: "skills/list", params: {} },
        z.object({
          skills: z.array(
            z.object({
              uri: z.string(),
              digest: z.string().optional(),
              publicMetadata: z.unknown().optional(),
            }),
          ),
        }),
      );
      expect(page.skills.length).toBe(PPID_SKILLS.length);
      expect(page.skills.map((skill) => skill.uri)).toEqual(PPID_SKILLS.map((skill) => skill.uri));
      expect(page.skills[0]).toMatchObject({
        uri: requiredValue(PPID_SKILLS[0]).uri,
        digest: requiredValue(PPID_SKILLS[0]).digest,
      });
      expect(page.skills.some((skill) => skill.uri === retiredSkillUri)).toBe(false);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("rejects reads of retired skill and reference URIs", async () => {
    const { client, server } = await connect();
    try {
      for (const uri of [retiredSkillUri, retiredReferenceUri]) {
        await expect(client.readResource({ uri })).rejects.toThrow();
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns SKILL.md and review metadata from the owning institution", async () => {
    const { client, server } = await connect();
    try {
      const contents = await client.readResource({ uri: requiredValue(PPID_SKILLS[0]).uri });
      const text = (contents.contents[0] as { text?: string | undefined }).text ?? "";
      expect(text).toContain("Permohonan Informasi PPID");

      const tools = await client.listTools();
      expect(tools.tools).toHaveLength(9);
      const create = tools.tools.find((tool) => tool.name === "ppid.create_information_request");
      expect(create?._meta?.["gov.gemastik/operationRole"]).toBe("submission");
      expect(create?._meta?.["gov.gemastik/review"]).toMatchObject(
        PPID_INFORMATION_REVIEW_METADATA,
      );
      expect(tools.tools.map((tool) => tool.name)).not.toContain("ppid.search_public_information");
      expect(tools.tools.map((tool) => tool.name)).not.toContain("ppid.get_service_statistics");
      expect(tools.tools.map((tool) => tool.name)).not.toContain("ppid.open_public_information");
    } finally {
      await client.close();
      await server.close();
    }
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
