import { describe, expect, it } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { buildAppMetadata } from "../src/contract.js";
import { registerUiApp } from "../src/server.js";

async function connect(server: McpServer) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe("registerUiApp", () => {
  it("registers a read-only opener and a ui:// resource with app MIME type", async () => {
    const server = new McpServer({ name: "test", version: "1.0.0" });
    const app = buildAppMetadata({
      view: "form",
      skillUri: "skill://ppid/permohonan-informasi/SKILL.md",
      openerTool: "ppid.open_information_form",
      resourceUri: "ui://ppid/form.html",
      operations: {
        validate: "ppid.validate_information_request",
        submit: "ppid.create_information_request",
      },
    });
    registerUiApp({
      server,
      toolName: "ppid.open_information_form",
      title: "Buka formulir",
      description: "Buka formulir tanpa mengirim permohonan.",
      resourceUri: "ui://ppid/form.html",
      resourceTitle: "Formulir PPID",
      html: "<!doctype html><title>form</title>",
      app,
      summary: "Formulir siap diisi.",
    });

    const client = await connect(server);
    try {
      const tools = await client.listTools();
      const opener = tools.tools.find((tool) => tool.name === "ppid.open_information_form");
      expect(opener).toBeDefined();
      expect(opener?.annotations?.readOnlyHint).toBe(true);
      const meta = (opener?._meta ?? {}) as Record<string, unknown>;
      expect(meta["ui"]).toEqual({
        resourceUri: "ui://ppid/form.html",
        visibility: ["model", "app"],
      });
      expect((meta["gov.gemastik/mcpApp"] as { view: string }).view).toBe("form");
      expect(meta["gov.gemastik/skillUri"]).toBe("skill://ppid/permohonan-informasi/SKILL.md");
      expect(meta["gov.gemastik/operationRole"]).toBe("read");

      const resources = await client.listResources();
      const resource = resources.resources.find((entry) => entry.uri === "ui://ppid/form.html");
      expect(resource?.mimeType).toBe("text/html;profile=mcp-app");
      const resourceContent = await client.readResource({ uri: "ui://ppid/form.html" });
      expect(resourceContent.contents[0]).toMatchObject({
        uri: "ui://ppid/form.html",
        mimeType: "text/html;profile=mcp-app",
        text: "<!doctype html><title>form</title>",
      });

      const result = await client.callTool({ name: "ppid.open_information_form", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        status: "ready",
        view: "form",
        resourceUri: "ui://ppid/form.html",
      });

      expect(tools.tools.some((tool) => tool.name === "ppid.create_information_request")).toBe(
        false,
      );
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("rejects non-ui resource URIs", () => {
    const server = new McpServer({ name: "test", version: "1.0.0" });
    const app = buildAppMetadata({
      view: "status",
      skillUri: "skill://x/status/SKILL.md",
      openerTool: "x.open_status",
      resourceUri: "https://example.test/app.html",
    });
    expect(() => {
      registerUiApp({
        server,
        toolName: "x.open_status",
        title: "Status",
        description: "Status",
        resourceUri: "https://example.test/app.html",
        resourceTitle: "Status",
        html: "<!doctype html>",
        app,
        summary: "Status",
      });
    }).toThrow(/ui:\/\//);
  });
});
