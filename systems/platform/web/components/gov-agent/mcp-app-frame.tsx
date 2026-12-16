"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";
import type { FormDraftView } from "./form-types";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export type MCPAppFailureStage =
  "connection" | "tools_list" | "resources_list" | "resource_read" | "iframe_init" | "draft_read";

const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,80}$/;

function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const entry = error as Record<string, unknown>;
    for (const key of ["code", "status", "statusCode"]) {
      const value = entry[key];
      if (typeof value === "string" && SAFE_CODE.test(value)) return value;
      if (typeof value === "number" && Number.isFinite(value)) return String(value);
    }
    if (error instanceof Error && error.name && SAFE_CODE.test(error.name)) return error.name;
  }
  return "UNKNOWN";
}

/** Log only the failing stage and a stable code; never draft values or credentials. */
function logStageFailure(stage: MCPAppFailureStage, code: string): void {
  console.warn(`[MCPAppFrame] stage=${stage} code=${SAFE_CODE.test(code) ? code : "UNKNOWN"}`);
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
  const lastRefreshKeyRef = useRef<string | null>(null);
  const [frameState, setFrameState] = useState<{
    draftId: string;
    status: "loading" | "ready" | "failed";
    resource: { draftId: string; html: string } | null;
  }>({ draftId: view.draftId, status: "loading", resource: null });
  const currentFrame =
    frameState.draftId === view.draftId
      ? frameState
      : { draftId: view.draftId, status: "loading" as const, resource: null };
  const status = currentFrame.status;
  const resource = currentFrame.resource;
  const uiResource = view.definition.uiResource;

  useEffect(() => {
    latest.current = { view, values, fieldErrors, onSaveField, onModelContext, onFallback };
  }, [view, values, fieldErrors, onSaveField, onModelContext, onFallback]);

  // Phase 1: discover the session-bound adapter tools and load the published
  // UI resource. Each failure has its own stage so connection, resource, and
  // draft problems can be diagnosed without logging citizen input.
  useEffect(() => {
    let cancelled = false;
    const isCancelled = () => cancelled;
    const controller = new AbortController();
    const client = new Client({ name: "Gov-Agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`/api/gov-agent/mcp/${conversationId}/${view.draftId}`, window.location.origin),
      {
        requestInit: { credentials: "same-origin", signal: controller.signal },
      },
    );

    const fail = (stage: MCPAppFailureStage, error: unknown, code?: string) => {
      if (isCancelled()) return;
      const resolved = code ?? errorCode(error);
      logStageFailure(stage, resolved);
      setFrameState({ draftId: view.draftId, status: "failed", resource: null });
      latest.current.onFallback("Formulir tidak dapat dimuat saat ini.");
    };

    void (async () => {
      try {
        await client.connect(transport);
      } catch (error) {
        fail("connection", error);
        return;
      }
      if (isCancelled()) return;
      clientRef.current = client;

      try {
        const listed = await client.listTools();
        if (isCancelled()) return;
        appToolsRef.current = new Set(
          listed.tools
            .filter((tool) => {
              const ui = record(tool._meta)?.ui;
              const visibility = record(ui)?.visibility;
              return Array.isArray(visibility) && visibility.includes("app");
            })
            .map((tool) => tool.name),
        );
      } catch (error) {
        fail("tools_list", error);
        return;
      }
      if (isCancelled()) return;

      if (!uiResource || !uiResource.startsWith("ui://") || uiResource.length > 2_048) {
        fail("resource_read", null, "RESOURCE_URI_INVALID");
        return;
      }

      let descriptorUri: string | null = null;
      try {
        const resources = await client.listResources();
        if (isCancelled()) return;
        descriptorUri = resources.resources.find((entry) => entry.uri === uiResource)?.uri ?? null;
      } catch (error) {
        fail("resources_list", error);
        return;
      }
      if (isCancelled()) return;
      if (!descriptorUri) {
        fail("resources_list", null, "RESOURCE_NOT_LISTED");
        return;
      }

      try {
        const read = await client.readResource({ uri: descriptorUri });
        if (isCancelled()) return;
        const html = read.contents.find(
          (entry): entry is { uri: string; text: string; mimeType?: string } =>
            "text" in entry && typeof entry.text === "string",
        )?.text;
        if (html === undefined) {
          fail("resource_read", null, "RESOURCE_MISSING");
          return;
        }
        if (html.trim().length === 0) {
          fail("resource_read", null, "RESOURCE_EMPTY");
          return;
        }
        if (new TextEncoder().encode(html).byteLength > 512 * 1024) {
          fail("resource_read", null, "RESOURCE_TOO_LARGE");
          return;
        }
        setFrameState({
          draftId: view.draftId,
          status: "loading",
          resource: { draftId: view.draftId, html: withSandboxCsp(html) },
        });
      } catch (error) {
        fail("resource_read", error);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      appToolsRef.current.clear();
      if (clientRef.current === client) clientRef.current = null;
      void client.close().catch(() => undefined);
      void transport.close().catch(() => undefined);
    };
  }, [conversationId, uiResource, view.draftId]);

  // Phase 2: connect the bridge to the iframe after the real resource is in
  // place. The form only becomes ready once the iframe has acknowledged the
  // initial saved draft state through refresh_form.
  useEffect(() => {
    if (!resource || resource.draftId !== view.draftId) return;
    const frame = iframeRef.current?.contentWindow;
    const client = clientRef.current;
    if (!frame || !client) {
      logStageFailure("iframe_init", "FRAME_NOT_READY");
      setFrameState({ draftId: view.draftId, status: "failed", resource });
      latest.current.onFallback("Formulir tidak dapat dimuat saat ini.");
      return;
    }

    let closed = false;
    let failed = false;
    const isInactive = () => closed || failed;
    const bridge = new AppBridge(
      null,
      { name: "Gov-Agent", version: "1.0.0" },
      {
        serverTools: {},
        serverResources: {},
        updateModelContext: { structuredContent: {} },
      },
    );
    let flush: (() => Promise<boolean>) | null = null;

    const fail = (stage: MCPAppFailureStage, error: unknown, code?: string) => {
      if (isInactive()) return;
      failed = true;
      const resolved = code ?? errorCode(error);
      logStageFailure(stage, resolved);
      setFrameState({ draftId: view.draftId, status: "failed", resource });
      latest.current.onFallback("Formulir tidak dapat dimuat saat ini.");
    };

    const refreshKey = (current: typeof latest.current) =>
      `${current.view.draftId}:${String(current.view.revision)}:${JSON.stringify(current.fieldErrors)}`;
    const markReady = () => {
      if (isInactive()) return;
      lastRefreshKeyRef.current = refreshKey(latest.current);
      setFrameState({ draftId: view.draftId, status: "ready", resource });
    };

    const timeout = setTimeout(() => {
      fail("iframe_init", null, "IFRAME_INIT_TIMEOUT");
    }, 10_000);

    bridge.oncalltool = async ({ name, arguments: args }) => {
      // Only tools discovered on the resource-owning Gov-Agent connection and
      // declared with app visibility may be called by the iframe. Model-only
      // tools and tools from another connection are rejected here.
      if (!appToolsRef.current.has(name)) {
        return toolError("Tool ini tidak tersedia untuk aplikasi formulir.");
      }
      try {
        const result = await client.callTool({ name, arguments: args ?? {} });
        return result;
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

    bridge.addEventListener("initialized", () => {
      if (isInactive()) return;
      clearTimeout(timeout);
      bridgeRef.current = bridge;
      flush = async () => {
        try {
          const result = await bridge.callTool({ name: "flush_form_fields", arguments: {} });
          return !result.isError;
        } catch {
          return false;
        }
      };
      flushRef.current = flush;

      void (async () => {
        try {
          const current = latest.current;
          await bridge.sendToolInput({
            arguments: originalToolArguments(current.view),
          });
          if (isInactive()) return;

          let read: Awaited<ReturnType<Client["callTool"]>>;
          try {
            read = await client.callTool({ name: "read_form_draft", arguments: {} });
          } catch (error) {
            fail("draft_read", error);
            return;
          }
          if (isInactive()) return;
          if (read.isError === true) {
            fail("draft_read", null, "DRAFT_READ_FAILED");
            return;
          }
          const structured = record(read.structuredContent) ?? { form: current.view };
          const form = record(structured.form) ?? current.view;
          const serverValues = record(form.values) ? form.values : current.values;
          await bridge.sendToolResult({
            content: Array.isArray(read.content)
              ? read.content
              : [{ type: "text", text: "Formulir dimuat." }],
            structuredContent: {
              ...structured,
              form: {
                ...form,
                values: serverValues,
                fieldErrors: current.fieldErrors,
              },
            },
            isError: false,
          });
          if (isInactive()) return;

          const applied = await bridge.callTool({
            name: "refresh_form",
            arguments: { fieldErrors: current.fieldErrors },
          });
          if (isInactive()) return;
          if (applied.isError) {
            fail("iframe_init", null, "INITIAL_DATA_NOT_RECEIVED");
            return;
          }
          markReady();
        } catch (error) {
          fail("iframe_init", error);
        }
      })();
    });

    void bridge.connect(new PostMessageTransport(frame, frame)).catch((error: unknown) => {
      fail("iframe_init", error);
    });

    return () => {
      closed = true;
      clearTimeout(timeout);
      if (bridgeRef.current === bridge) bridgeRef.current = null;
      if (flushRef.current === flush) flushRef.current = null;
      void bridge.close().catch(() => undefined);
    };
  }, [flushRef, resource, view.draftId, view.operation]);

  useEffect(() => {
    if (status !== "ready" || !bridgeRef.current) return;
    const key = `${view.draftId}:${String(view.revision)}:${JSON.stringify(fieldErrors)}`;
    if (lastRefreshKeyRef.current === key) return;
    lastRefreshKeyRef.current = key;
    // After a manual or AI save, reload state through the app-only draft read
    // tool. The view keeps unsaved citizen typing when the revision conflicts.
    void bridgeRef.current
      .callTool({ name: "refresh_form", arguments: { fieldErrors } })
      .catch(() => undefined);
  }, [view.draftId, view.revision, fieldErrors, status]);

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
        srcDoc={
          resource?.draftId === view.draftId
            ? resource.html
            : "<!doctype html><title>Formulir</title>"
        }
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onError={() => {
          logStageFailure("iframe_init", "IFRAME_LOAD_FAILED");
          setFrameState({ draftId: view.draftId, status: "failed", resource });
          latest.current.onFallback("Formulir tidak dapat dimuat saat ini.");
        }}
      />
    </div>
  );
}
