import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { createPpidMcpServer } from "../../src/ppid/server.js";
import { PPID_INFORMATION_REVIEW_METADATA, PPID_SKILLS } from "../../src/ppid/skill.js";
import type { PpidClient } from "../../src/ppid/client.js";
import type { PpidContractValidators } from "../../src/ppid/contracts.js";

const contracts: PpidContractValidators = {
  operationIds: () => [],
  toolNames: () => [],
  assertIntegrationRequest: () => {},
  assertIntegrationResponse: () => {},
  assertMcpOutput: () => {},
};

async function connect() {
  const server = createPpidMcpServer({} as PpidClient, contracts);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "ppid-skill-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe("PPID skills over MCP", () => {
  it("publishes skill resources and the 2026 skills/list contract", async () => {
    const { client, server } = await connect();
    try {
      const resources = await client.listResources();
      expect(resources.resources.map((resource) => resource.uri)).toContain(PPID_SKILLS[0].uri);
      const request = client.request.bind(client) as unknown as (
        request: unknown,
        schema: unknown,
      ) => Promise<{ skills: Array<{ uri: string; digest: string }> }>;
      const page = await request(
        { method: "skills/list", params: {} },
        z.object({
          skills: z.array(z.object({ uri: z.string(), digest: z.string().optional() })),
        }),
      );
      expect(page.skills.length).toBe(PPID_SKILLS.length);
      expect(page.skills[0]).toMatchObject({
        uri: PPID_SKILLS[0].uri,
        digest: PPID_SKILLS[0].digest,
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns SKILL.md and review metadata from the owning institution", async () => {
    const { client, server } = await connect();
    try {
      const contents = await client.readResource({ uri: PPID_SKILLS[0].uri });
      const text = (contents.contents[0] as { text?: string }).text ?? "";
      expect(text).toContain("Permohonan informasi PPID");

      const tools = await client.listTools();
      const create = tools.tools.find((tool) => tool.name === "ppid.create_information_request");
      expect(create?._meta?.["gov.gemastik/operationRole"]).toBe("submission");
      expect(create?._meta?.["gov.gemastik/review"]).toMatchObject(
        PPID_INFORMATION_REVIEW_METADATA,
      );
    } finally {
      await client.close();
      await server.close();
    }
  });
});
