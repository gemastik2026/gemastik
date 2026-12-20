import { describe, expect, it, vi } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createReadAppMcpServer } from "../../src/conversations/read-app-mcp.controller";
import type { AgentMcpAppProjection } from "../../src/conversations/agent/agent-mcp";
import {
  McpAppSessionService,
  type ReadAppState,
} from "../../src/conversations/agent/mcp-app-session.service";
import { instantiate } from "../helpers/runtime";

const appProjection: AgentMcpAppProjection = {
  schemaVersion: 1,
  view: "status",
  skillUri: "skill://ppid/status-ppid/SKILL.md",
  openerTool: "ppid.open_status",
  resourceUri: "ui://ppid/status.html",
  operations: { status: "ppid.lookup_status" },
  appTools: ["read_app_state"],
};

function fakeService(state: ReadAppState) {
  const service = instantiate(McpAppSessionService, [{}, {}, {}, {}]);
  vi.spyOn(service, "describe").mockResolvedValue({
    app: appProjection,
    title: "Status PPID",
  });
  vi.spyOn(service, "resource").mockResolvedValue({
    uri: "ui://ppid/status.html",
    html: "<!doctype html><title>status</title>",
    app: appProjection,
  });
  const stateMock = vi.spyOn(service, "state").mockResolvedValue(state);
  return { service, state: stateMock };
}

async function connect(server: ReturnType<typeof createReadAppMcpServer>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "read-app-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe("read app MCP adapter", () => {
  it("exposes only the app-only read tool and the ui:// resource", async () => {
    const { service, state } = fakeService({
      kind: "status",
      status: "ok",
      items: [{ ticket_number: "PPID-1", status: "selesai" }],
      page: 1,
      page_size: 5,
      total_items: 1,
      total_pages: 1,
    });
    const server = createReadAppMcpServer({
      app: service,
      conversationId: "conversation",
      bindingHash: "binding",
      openerTool: "ppid.open_status",
      resourceUri: "ui://ppid/status.html",
      title: "Status PPID",
    });
    const client = await connect(server);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toEqual(["read_app_state"]);
      expect(tools.tools[0]?._meta).toMatchObject({ ui: { visibility: ["app"] } });

      const resources = await client.listResources();
      expect(resources.resources.map((entry) => entry.uri)).toEqual(["ui://ppid/status.html"]);

      const result = await client.callTool({
        name: "read_app_state",
        arguments: { ticket_number: "PPID-1" },
      });
      expect(result.structuredContent).toMatchObject({
        state: { status: "ok", items: [{ ticket_number: "PPID-1" }] },
      });
      expect(state).toHaveBeenCalledWith(
        expect.objectContaining({ args: { ticket_number: "PPID-1" } }),
      );
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("rejects retired archive search arguments", async () => {
    const { service, state } = fakeService({
      kind: "status",
      status: "empty",
      items: [],
      page: 1,
      page_size: 5,
      total_items: 0,
      total_pages: 0,
    });
    const server = createReadAppMcpServer({
      app: service,
      conversationId: "conversation",
      bindingHash: "binding",
      openerTool: "ppid.open_status",
      resourceUri: "ui://ppid/status.html",
      title: "Status PPID",
    });
    const client = await connect(server);
    try {
      const result = await client.callTool({
        name: "read_app_state",
        arguments: { search: "anggaran" },
      });
      expect(result.isError).toBe(true);
      expect(state).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });
});
