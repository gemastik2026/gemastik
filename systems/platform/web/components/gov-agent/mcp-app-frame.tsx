"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";
import type { FormDraftView } from "./form-types";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

type MCPAppFrameProps = {
  conversationId: string;
  view: FormDraftView;
  values: Record<string, string>;
  fieldErrors: Record<string, string[]>;
  onSaveField: (fieldKey: string, value: string) => Promise<boolean>;
  onModelContext: (text: string) => void;
  onFallback: (reason: string) => void;
  onRetry: () => void;
  flushRef: RefObject<(() => Promise<boolean>) | null>;
};

function originalToolArguments(view: FormDraftView) {
  // The opener arguments are intentionally small; UI state travels separately
  // through `ui/notifications/tool-result` as required by MCP Apps.
  return {
    draftId: view.draftId,
    operation: view.operation,
  };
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

export function MCPAppFrame({
  conversationId,
  view,
  values,
  fieldErrors,
  onSaveField,
  onModelContext,
  onFallback,
  onRetry,
  flushRef,
}: MCPAppFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const bridgeRef = useRef<AppBridge | null>(null);
  const clientRef = useRef<Client | null>(null);
  const appToolsRef = useRef<Set<string>>(new Set());
  const latest = useRef({ view, values, fieldErrors, onSaveField, onModelContext, onFallback });
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [readyKey, setReadyKey] = useState(0);
  const [resource, setResource] = useState<{ draftId: string; html: string } | null>(null);

  useEffect(() => {
    latest.current = { view, values, fieldErrors, onSaveField, onModelContext, onFallback };
  }, [view, values, fieldErrors, onSaveField, onModelContext, onFallback]);

  useEffect(() => {
    const frame = iframeRef.current?.contentWindow;
    if (!frame) return;
    let closed = false;
    const client = new Client({ name: "Gov-Agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(
        `/api/gov-agent/mcp/${conversationId}/${view.draftId}`,
        window.location.origin,
      ),
      { requestInit: { credentials: "same-origin" } },
    );
    const bridge = new AppBridge(null, { name: "Gov-Agent", version: "1.0.0" }, {
      serverTools: {},
      serverResources: {},
      updateModelContext: { structuredContent: {} },
    });
    const fail = () => {
      if (closed) return;
      setStatus("failed");
      latest.current.onFallback("Formulir tidak dapat dimuat saat ini.");
    };
    const timer = setTimeout(fail, 10_000);
    const clientReady = (async () => {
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
      // Resource discovery is part of the MCP Apps lifecycle. The iframe is
      // served by the same session-bound adapter so the resource and draft
      // tools always belong to one connection.
      const resources = await client.listResources().catch(() => ({ resources: [] }));
      const descriptor = resources.resources.find(
        (entry) => entry.uri === latest.current.view.definition.uiResource,
      );
      if (descriptor) {
        const read = await client.readResource({ uri: descriptor.uri }).catch(() => null);
        const html = read?.contents.find(
          (entry): entry is { uri: string; text: string; mimeType?: string } =>
            "text" in entry && typeof entry.text === "string",
        )?.text;
        if (html) setResource({ draftId: view.draftId, html: withSandboxCsp(html) });
      }
    })();
    clientReady.catch(fail);

    const sendInitialState = async () => {
      const current = latest.current;
      await bridge.sendToolInput({
        arguments: originalToolArguments(current.view),
      });
      const read = await client.callTool({ name: "read_form_draft", arguments: {} });
      const structured = record(read.structuredContent) ?? { form: current.view };
      const form = record(structured.form) ?? current.view;
      await bridge.sendToolResult({
        content: Array.isArray(read.content)
          ? (read.content as Array<{ type: "text"; text: string }>)
          : [{ type: "text", text: "Formulir dimuat." }],
        structuredContent: {
          ...structured,
          form: {
            ...form,
            values: current.values,
            fieldErrors: current.fieldErrors,
          },
        },
        isError: read.isError === true,
      });
    };

    bridge.addEventListener("initialized", () => {
      if (closed) return;
      clearTimeout(timer);
      bridgeRef.current = bridge;
      clientRef.current = client;
      flushRef.current = async () => {
        try {
          const result = await bridge.callTool({ name: "flush_form_fields", arguments: {} });
          return !result.isError;
        } catch {
          return false;
        }
      };
      setStatus("ready");
      setReadyKey((previous) => previous + 1);
      void clientReady.then(sendInitialState).catch(fail);
    });

    bridge.oncalltool = async ({ name, arguments: args }) => {
      // Only tools discovered on the resource-owning Gov-Agent connection and
      // declared with app visibility may be called by the iframe. Model-only
      // tools and tools from another connection are rejected here.
      if (!appToolsRef.current.has(name)) {
        return toolError("Tool ini tidak tersedia untuk aplikasi formulir.");
      }
      try {
        const result = await client.callTool({ name, arguments: args ?? {} });
        return result as never;
      } catch {
        return toolError("Perubahan belum tersimpan.");
      }
    };

    bridge.onupdatemodelcontext = ({ structuredContent }) => {
      const fieldKey = structuredContent?.fieldKey;
      if (typeof fieldKey !== "string") return Promise.resolve({});
      const field = latest.current.view.definition.fields.find(({ path }) => path === fieldKey);
      if (!field) return Promise.resolve({});
      latest.current.onModelContext(field.path);
      return Promise.resolve({});
    };

    void bridge.connect(new PostMessageTransport(frame, frame)).catch(fail);

    return () => {
      closed = true;
      clearTimeout(timer);
      bridgeRef.current = null;
      clientRef.current = null;
      appToolsRef.current.clear();
      flushRef.current = null;
      void bridge.close().catch(() => undefined);
      void client.close().catch(() => undefined);
      void transport.close().catch(() => undefined);
    };
  }, [conversationId, view.draftId, flushRef]);

  useEffect(() => {
    if (status !== "ready" || !bridgeRef.current) return;
    // After a manual or AI save, reload state through the app-only draft read
    // tool. The view keeps unsaved citizen typing when the revision conflicts.
    void bridgeRef.current
      .callTool({ name: "refresh_form", arguments: { fieldErrors } })
      .catch(() => undefined);
  }, [readyKey, view.revision, fieldErrors, status]);

  if (status === "failed") {
    return (
      <div className="mcp-app mcp-app--failed" role="status">
        <p>
          <AlertTriangle size={16} aria-hidden="true" /> Aplikasi formulir khusus tidak dapat
          dimuat. Anda dapat melanjutkan lewat chat.
        </p>
        <div className="form-panel__row">
          <button type="button" className="form-panel__primary" onClick={onRetry}>
            <RotateCcw size={15} aria-hidden="true" /> Coba lagi
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mcp-app">
      {status === "loading" ? (
        <p className="mcp-app__loading" role="status">
          <Loader2 size={16} className="form-panel__spinner" aria-hidden="true" /> Memuat aplikasi
          formulir…
        </p>
      ) : null}
      {/* The resource is injected into a sandboxed opaque origin. Without
          allow-same-origin the app cannot read host cookies or the parent DOM. */}
      <iframe
        ref={iframeRef}
        key={view.draftId}
        title="Aplikasi formulir layanan"
        className="mcp-app__frame"
        data-draft-id={view.draftId}
        srcDoc={resource?.draftId === view.draftId ? resource.html : "<!doctype html><title>Formulir</title>"}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onError={() => {
          setStatus("failed");
          onFallback("Formulir tidak dapat dimuat saat ini.");
        }}
      />
    </div>
  );
}
