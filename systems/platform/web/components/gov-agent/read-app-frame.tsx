"use client";

import { useEffect, useRef, useState } from "react";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";

type ReadAppDescriptor = {
  view: "search" | "status";
  openerTool: string;
  resourceUri: string;
  title: string;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function withSandboxCsp(html: string): string {
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}" />`;
  return /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (head) => `${head}${meta}`)
    : `${meta}${html}`;
}

/**
 * Host for read-only MCP Apps (status and public search).
 *
 * The iframe is sandboxed without same-origin access. The adapter connection is
 * bound to the citizen cookie and only exposes `read_app_state`; no draft,
 * document, or transaction tool is registered on this session.
 */
export function ReadAppFrame({
  conversationId,
  app,
  onFallback,
}: {
  conversationId: string;
  app: ReadAppDescriptor;
  onFallback: (reason: string) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const bridgeRef = useRef<AppBridge | null>(null);
  const clientRef = useRef<Client | null>(null);
  const appToolsRef = useRef<Set<string>>(new Set());
  const onFallbackRef = useRef(onFallback);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [resource, setResource] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    onFallbackRef.current = onFallback;
  }, [onFallback]);

  useEffect(() => {
    const frame = iframeRef.current?.contentWindow;
    if (!frame) return;
    let closed = false;
    const client = new Client({ name: "Gov-Agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(
        `/api/gov-agent/mcp-app/${conversationId}/${encodeURIComponent(app.openerTool)}`,
        window.location.origin,
      ),
      { requestInit: { credentials: "same-origin" } },
    );
    const bridge = new AppBridge(
      null,
      { name: "Gov-Agent", version: "1.0.0" },
      {
        serverTools: {},
        serverResources: {},
        updateModelContext: { structuredContent: {} },
      },
    );
    const fail = () => {
      if (closed) return;
      setStatus("failed");
      onFallbackRef.current("Aplikasi layanan tidak dapat dimuat. Lanjutkan melalui chat.");
    };
    const timer = setTimeout(fail, 10_000);

    const load = (async () => {
      await client.connect(transport);
      const listed = await client.listTools();
      appToolsRef.current = new Set(
        listed.tools
          .filter((tool) => {
            const ui = record(tool._meta)?.ui;
            const visibility = record(ui)?.visibility;
            return Array.isArray(visibility) && visibility.includes("app");
          })
          .map((tool) => tool.name),
      );
      const resources = await client.listResources().catch(() => ({ resources: [] }));
      const descriptor = resources.resources.find((entry) => entry.uri === app.resourceUri);
      if (descriptor) {
        const read = await client.readResource({ uri: descriptor.uri }).catch(() => null);
        const html = read?.contents.find(
          (entry): entry is { uri: string; text: string; mimeType?: string } =>
            "text" in entry && typeof entry.text === "string",
        )?.text;
        if (html) setResource(withSandboxCsp(html));
      }
    })();
    load.catch(fail);

    const sendInitialState = async () => {
      await bridge.sendToolInput({ arguments: { openerTool: app.openerTool } });
      const result = await client.callTool({ name: "read_app_state", arguments: {} });
      await bridge.sendToolResult({
        content: Array.isArray(result.content)
          ? result.content
          : [{ type: "text", text: "Data layanan dimuat." }],
        structuredContent: record(result.structuredContent) ?? {},
        isError: result.isError === true,
      });
    };

    bridge.addEventListener("initialized", () => {
      if (closed) return;
      clearTimeout(timer);
      bridgeRef.current = bridge;
      clientRef.current = client;
      setStatus("ready");
      void load.then(sendInitialState).catch(fail);
    });

    bridge.oncalltool = async ({ name, arguments: args }) => {
      if (!appToolsRef.current.has(name)) {
        return toolError("Tool ini tidak tersedia untuk aplikasi baca.");
      }
      try {
        return await client.callTool({ name, arguments: args ?? {} });
      } catch {
        return toolError("Data belum dapat dimuat.");
      }
    };

    void bridge.connect(new PostMessageTransport(frame, frame)).catch(fail);

    return () => {
      closed = true;
      clearTimeout(timer);
      bridgeRef.current = null;
      clientRef.current = null;
      appToolsRef.current.clear();
      void bridge.close().catch(() => undefined);
      void client.close().catch(() => undefined);
      void transport.close().catch(() => undefined);
    };
  }, [conversationId, app.openerTool, app.resourceUri, retryKey]);

  if (status === "failed") {
    return (
      <div className="mcp-app mcp-app--failed" role="status">
        <p>
          <AlertTriangle size={16} aria-hidden="true" /> Aplikasi layanan tidak dapat dimuat.
          Lanjutkan melalui chat.
        </p>
        <button
          type="button"
          className="form-panel__primary"
          onClick={() => {
            setStatus("loading");
            setRetryKey((value) => value + 1);
          }}
        >
          <RotateCcw size={15} aria-hidden="true" /> Coba lagi
        </button>
      </div>
    );
  }

  return (
    <div className="mcp-app">
      {status === "loading" ? (
        <p className="mcp-app__loading" role="status">
          <Loader2 size={16} className="form-panel__spinner" aria-hidden="true" /> Memuat aplikasi
          layanan…
        </p>
      ) : null}
      <iframe
        ref={iframeRef}
        key={`${app.openerTool}-${String(retryKey)}`}
        title={app.title}
        className="mcp-app__frame"
        data-app-view={app.view}
        srcDoc={resource ?? "<!doctype html><title>Layanan</title>"}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onError={() => {
          setStatus("failed");
          onFallback("Aplikasi layanan tidak dapat dimuat.");
        }}
      />
    </div>
  );
}
