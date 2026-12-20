import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import {
  createFormMcpServer,
  FORM_APP_RESOURCE_MIME,
  type FormMcpDraftSource,
} from "../../src/conversations/form-mcp.controller";

const view = {
  draftId: "00000000-0000-4000-8000-000000000501",
  revision: 2,
  status: "active",
  operation: "ppid.create_information_request",
  definition: {
    serviceName: "Permohonan informasi",
    uiResource: "ui://ppid/permohonan-informasi.html",
    fields: [],
    documents: [],
  },
  values: {},
  documents: {},
  frozen: false,
};

describe("Gov-Agent form MCP adapter", () => {
  it("discovers the institution resource and app-only draft tools on one connection", async () => {
    const get = vi.fn((_input: Parameters<FormMcpDraftSource["get"]>[0]) => Promise.resolve(view));
    const patch = vi.fn((_input: Parameters<FormMcpDraftSource["patch"]>[0]) =>
      Promise.resolve({ ...view, revision: 3 }),
    );
    const appResource = vi.fn((_input: Parameters<FormMcpDraftSource["appResource"]>[0]) =>
      Promise.resolve({
        uri: "ui://ppid/permohonan-informasi.html",
        mimeType: FORM_APP_RESOURCE_MIME,
        html: "<!doctype html><title>Formulir</title>",
      }),
    );
    const drafts: FormMcpDraftSource = { get, patch, appResource };
    const server = createFormMcpServer({
      drafts,
      conversationId: "00000000-0000-4000-8000-000000000500",
      draftId: view.draftId,
      bindingHash: "binding",
      initial: view,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "adapter-test", version: "1.0.0" });
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
        "read_form_draft",
        "save_form_draft",
      ]);
      for (const tool of tools.tools) {
        expect(tool._meta?.["ui"]).toEqual({ visibility: ["app"] });
      }
      expect(
        tools.tools.find((tool) => tool.name === "read_form_draft")?.annotations?.readOnlyHint,
      ).toBe(true);

      const resources = await client.listResources();
      expect(resources.resources.map((resource) => resource.uri)).toEqual([
        "ui://ppid/permohonan-informasi.html",
      ]);
      const resource = await client.readResource({ uri: "ui://ppid/permohonan-informasi.html" });
      expect(resource.contents[0]).toMatchObject({
        uri: "ui://ppid/permohonan-informasi.html",
        mimeType: FORM_APP_RESOURCE_MIME,
      });

      const read = await client.callTool({ name: "read_form_draft", arguments: {} });
      expect(read.structuredContent).toMatchObject({ form: { revision: 2 } });

      const saved = await client.callTool({
        name: "save_form_draft",
        arguments: {
          baseRevision: 2,
          changeId: "change-1",
          changes: [{ fieldKey: "tujuan_penggunaan", value: "Skripsi" }],
          documents: [],
        },
      });
      expect(patch).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: "00000000-0000-4000-8000-000000000500",
          draftId: view.draftId,
          baseRevision: 2,
        }),
      );
      expect(saved.structuredContent).toMatchObject({ form: { revision: 3 } });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
