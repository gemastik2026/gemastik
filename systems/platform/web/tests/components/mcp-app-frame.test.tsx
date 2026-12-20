import { createRef } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MCPAppFrame } from "@/components/gov-agent/mcp-app-frame";
import type { FormDraftView } from "@/components/gov-agent/form-types";

const behavior = vi.hoisted(() => ({
  connectError: null as Error | null,
  listToolsError: null as Error | null,
  resources: [
    {
      uri: "ui://ppid/permohonan-informasi.html",
      name: "Formulir",
      mimeType: "text/html;profile=mcp-app",
    },
  ] as Array<{ uri: string; name: string; mimeType: string }>,
  listResourcesError: null as Error | null,
  resourceText: "<!doctype html><html><body>Formulir</body></html>",
  readResourceError: null as Error | null,
  draftError: null as Error | null,
  draftIsError: false,
  bridgeConnectError: null as Error | null,
  fireInitialized: true,
  initialDataError: false,
  calls: [] as string[],
  clientCloseCount: 0,
}));

vi.mock("@modelcontextprotocol/ext-apps/app-bridge", () => ({
  AppBridge: class {
    oncalltool = undefined;
    onupdatemodelcontext = undefined;
    private listeners = new Map<string, Array<() => void>>();
    addEventListener(name: string, listener: () => void) {
      const list = this.listeners.get(name) ?? [];
      list.push(listener);
      this.listeners.set(name, list);
    }
    connect() {
      behavior.calls.push("bridge.connect");
      if (behavior.bridgeConnectError) return Promise.reject(behavior.bridgeConnectError);
      if (behavior.fireInitialized) {
        setTimeout(() => {
          for (const listener of this.listeners.get("initialized") ?? []) listener();
        }, 0);
      }
      return Promise.resolve();
    }
    sendToolInput() {
      behavior.calls.push("sendToolInput");
      return Promise.resolve();
    }
    sendToolResult() {
      behavior.calls.push("sendToolResult");
      return Promise.resolve();
    }
    callTool({ name }: { name: string }) {
      behavior.calls.push(`bridge.callTool:${name}`);
      if (name === "refresh_form" && behavior.initialDataError) {
        return Promise.resolve({ isError: true, content: [] });
      }
      return Promise.resolve({ isError: false, content: [] });
    }
    close() {
      return Promise.resolve();
    }
  },
  PostMessageTransport: class {
    readonly kind = "transport";
  },
}));

vi.mock("@modelcontextprotocol/client", () => ({
  Client: class {
    connect() {
      behavior.calls.push("client.connect");
      return behavior.connectError ? Promise.reject(behavior.connectError) : Promise.resolve();
    }
    close() {
      behavior.clientCloseCount += 1;
      return Promise.resolve();
    }
    listTools() {
      if (behavior.listToolsError) return Promise.reject(behavior.listToolsError);
      return Promise.resolve({
        tools: [
          { name: "read_form_draft", _meta: { ui: { visibility: ["app"] } } },
          { name: "save_form_draft", _meta: { ui: { visibility: ["app"] } } },
        ],
      });
    }
    listResources() {
      if (behavior.listResourcesError) return Promise.reject(behavior.listResourcesError);
      return Promise.resolve({ resources: behavior.resources });
    }
    readResource({ uri }: { uri: string }) {
      if (behavior.readResourceError) return Promise.reject(behavior.readResourceError);
      return Promise.resolve({
        contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: behavior.resourceText }],
      });
    }
    callTool({ name }: { name: string }) {
      if (name === "read_form_draft") {
        if (behavior.draftError) return Promise.reject(behavior.draftError);
        return Promise.resolve({
          isError: behavior.draftIsError,
          content: [],
          structuredContent: {
            form: {
              draftId: "draft-a",
              revision: 3,
              values: { nama_lengkap: "Nilai tersimpan" },
            },
          },
        });
      }
      return Promise.resolve({ isError: false, content: [] });
    }
  },
  StreamableHTTPClientTransport: class {
    close() {
      return Promise.resolve();
    }
  },
}));

function view(draftId: string): FormDraftView {
  return {
    draftId,
    revision: 3,
    status: "active",
    operation: "ppid.create_information_request",
    service: {
      skillId: "00000000-0000-4000-8000-000000000302",
      revisionId: "00000000-0000-4000-8000-000000000302",
      activationVersion: 1,
    },
    definition: {
      schemaVersion: 1,
      serviceName: "Permohonan informasi",
      action: "Kirim permohonan",
      aiHelp: true,
      uiResource: "ui://ppid/permohonan-informasi.html",
      groups: [],
      fields: [],
      documents: [],
    },
    values: { nama_lengkap: "Nilai tersimpan" },
    documents: {},
    switches: { form: true, aiHelp: false, mcpApps: true },
    frozen: false,
    updatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

function renderFrame(
  input: { draftId?: string | undefined; onFallback?: ((reason: string) => void) | undefined } = {},
) {
  const flushRef = createRef<(() => Promise<boolean>) | null>();
  const draftId = input.draftId ?? "00000000-0000-4000-8000-000000000301";
  const rendered = render(
    <MCPAppFrame
      conversationId="00000000-0000-4000-8000-000000000102"
      view={view(draftId)}
      values={{ nama_lengkap: "Nilai tersimpan" }}
      fieldErrors={{}}
      onSaveField={vi.fn(() => Promise.resolve(true))}
      onModelContext={vi.fn()}
      onFallback={input.onFallback ?? vi.fn()}
      onRetry={vi.fn()}
      flushRef={flushRef}
    />,
  );
  return { ...rendered, flushRef };
}

beforeEach(() => {
  vi.clearAllMocks();
  behavior.connectError = null;
  behavior.listToolsError = null;
  behavior.resources = [
    {
      uri: "ui://ppid/permohonan-informasi.html",
      name: "Formulir",
      mimeType: "text/html;profile=mcp-app",
    },
  ];
  behavior.listResourcesError = null;
  behavior.resourceText = "<!doctype html><html><body>Formulir</body></html>";
  behavior.readResourceError = null;
  behavior.draftError = null;
  behavior.draftIsError = false;
  behavior.bridgeConnectError = null;
  behavior.fireInitialized = true;
  behavior.initialDataError = false;
  behavior.calls = [];
  behavior.clientCloseCount = 0;
});

describe("MCPAppFrame failure stages", () => {
  it("reports connection failures separately and keeps a retry action", async () => {
    behavior.connectError = Object.assign(new Error("offline"), { code: "NETWORK_DOWN" });
    const onFallback = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderFrame({ onFallback });
    expect(await screen.findByRole("button", { name: /Coba lagi/ })).toBeInTheDocument();
    expect(onFallback).toHaveBeenCalledWith("Formulir tidak dapat dimuat saat ini.");
    expect(warn).toHaveBeenCalledWith("[MCPAppFrame] stage=connection code=NETWORK_DOWN");
    warn.mockRestore();
  });

  it("reports missing resources without treating the iframe as ready", async () => {
    behavior.resources = [];
    const onFallback = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderFrame({ onFallback });
    expect(await screen.findByRole("button", { name: /Coba lagi/ })).toBeInTheDocument();
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[MCPAppFrame] stage=resources_list code=RESOURCE_NOT_LISTED",
    );
    warn.mockRestore();
  });

  it("reports iframe initialization failures separately", async () => {
    behavior.bridgeConnectError = Object.assign(new Error("no bridge"), { code: "IFRAME_ERR" });
    const onFallback = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderFrame({ onFallback });
    expect(await screen.findByRole("button", { name: /Coba lagi/ })).toBeInTheDocument();
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[MCPAppFrame] stage=iframe_init code=IFRAME_ERR");
    warn.mockRestore();
  });

  it("reports draft read failures separately from connection failures", async () => {
    behavior.draftIsError = true;
    const onFallback = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderFrame({ onFallback });
    expect(await screen.findByRole("button", { name: /Coba lagi/ })).toBeInTheDocument();
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[MCPAppFrame] stage=draft_read code=DRAFT_READ_FAILED");
    warn.mockRestore();
  });

  it("marks the form ready only after initial draft data is acknowledged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { flushRef } = renderFrame();
    await waitFor(() => {
      expect(flushRef.current).not.toBeNull();
    });
    expect(behavior.calls).toEqual([
      "client.connect",
      "bridge.connect",
      "sendToolInput",
      "sendToolResult",
      "bridge.callTool:refresh_form",
    ]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("cancels an older draft load when switching to another draft", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const onFallback = vi.fn();
    const { rerender, flushRef } = renderFrame({ onFallback });
    await waitFor(() => {
      expect(flushRef.current).not.toBeNull();
    });
    const closeCount = behavior.clientCloseCount;
    behavior.calls = [];
    rerender(
      <MCPAppFrame
        conversationId="00000000-0000-4000-8000-000000000102"
        view={view("00000000-0000-4000-8000-000000000303")}
        values={{}}
        fieldErrors={{}}
        onSaveField={vi.fn(() => Promise.resolve(true))}
        onModelContext={vi.fn()}
        onFallback={onFallback}
        onRetry={vi.fn()}
        flushRef={flushRef}
      />,
    );
    await waitFor(() => {
      expect(behavior.clientCloseCount).toBeGreaterThan(closeCount);
    });
    expect(onFallback).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
