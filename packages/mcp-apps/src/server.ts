import { createRequire } from "node:module";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  APP_VIEWS,
  DOCUMENT_POLICY_META,
  FORM_META,
  FORM_UI_RESOURCE_META,
  MCP_APP_META,
  type AppView,
  type DocumentPolicy,
  type FormMetadata,
  type McpAppMetadata,
} from "./contract.js";

/**
 * ext-apps 2.x is an ESM-only package while NestJS builds CommonJS. Node 22
 * supports `require()` of ESM, and `createRequire` keeps the import loadable
 * from the compiled CJS output without pulling the package into the iframe
 * bundle.
 */
type AppServerHelpers = {
  registerAppTool: (
    server: McpServer,
    name: string,
    config: Record<string, unknown>,
    callback: (args: Record<string, unknown>, ctx: unknown) => unknown,
  ) => unknown;
  registerAppResource: (
    server: McpServer,
    name: string,
    uri: string,
    config: Record<string, unknown>,
    callback: (uri: URL, ctx: unknown) => unknown,
  ) => unknown;
  RESOURCE_MIME_TYPE: string;
};

const extApps = createRequire(__filename)(
  "@modelcontextprotocol/ext-apps/server",
) as AppServerHelpers;

export const RESOURCE_MIME_TYPE = extApps.RESOURCE_MIME_TYPE;

const openOutputSchema = z.object({
  status: z.literal("ready"),
  view: z.enum(APP_VIEWS),
  resourceUri: z.string().min(1),
  summary: z.string().min(1),
  data: z.record(z.string(), z.unknown()).optional(),
});

export type OpenViewResult = z.infer<typeof openOutputSchema>;

export type UiAppOptions = {
  server: McpServer;
  toolName: string;
  title: string;
  description: string;
  resourceUri: string;
  resourceTitle: string;
  html: string;
  app: McpAppMetadata;
  summary: string;
  /** Additional, local metadata merged into the opener tool (form, policy, ...). */
  metadata?: Record<string, unknown>;
  data?: Record<string, unknown>;
};

function assertUiUri(uri: string): void {
  if (!uri.startsWith("ui://") || uri.length > 2_048) {
    throw new Error("MCP App resource URI must be a ui:// URI");
  }
}

/**
 * Register an opener tool and its MCP App resource.
 *
 * The opener is a read-only presentation tool: it never calls an institution
 * transaction. `_meta.ui.resourceUri` points at the `ui://` resource whose MIME
 * type is `text/html;profile=mcp-app`. The model receives a safe text summary
 * while the host receives `structuredContent` validated by `outputSchema`.
 */
export function registerUiApp(options: UiAppOptions): void {
  const { server, toolName, resourceUri, app } = options;
  assertUiUri(resourceUri);
  if (app.resourceUri !== resourceUri) {
    throw new Error("MCP App metadata resourceUri must match the registered resource");
  }

  extApps.registerAppTool(
    server,
    toolName,
    {
      title: options.title,
      description: options.description,
      inputSchema: z.object({}).strict(),
      outputSchema: openOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ...(options.metadata ?? {}),
        [MCP_APP_META]: app,
        "gov.gemastik/skillUri": app.skillUri,
        "gov.gemastik/operationRole": app.view === "status" ? "status" : "read",
        "gov.gemastik/operationClass": "read",
        ...(app.view === "form" ? { [FORM_UI_RESOURCE_META]: resourceUri } : {}),
        ui: { resourceUri, visibility: ["model", "app"] },
      },
    },
    () => ({
      content: [
        {
          type: "text" as const,
          text: options.summary,
        },
      ],
      structuredContent: {
        status: "ready" as const,
        view: app.view,
        resourceUri,
        summary: options.summary,
        ...(options.data ? { data: options.data } : {}),
      },
    }),
  );

  extApps.registerAppResource(
    server,
    options.resourceTitle,
    resourceUri,
    {
      title: options.resourceTitle,
      description: options.description,
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          csp: {
            connectDomains: [],
            resourceDomains: [],
            frameDomains: [],
          },
          prefersBorder: false,
        },
        [MCP_APP_META]: app,
      },
    },
    () => ({
      contents: [
        {
          uri: resourceUri,
          mimeType: RESOURCE_MIME_TYPE,
          text: options.html,
        },
      ],
    }),
  );
}

export function formOpenMetadata(input: {
  form: FormMetadata;
  policy: DocumentPolicy;
  app: McpAppMetadata;
}): Record<string, unknown> {
  return {
    [FORM_META]: input.form,
    [DOCUMENT_POLICY_META]: input.policy,
    "gov.gemastik/operationRole": "read",
    "gov.gemastik/operationClass": "read",
    [MCP_APP_META]: input.app,
  };
}

/**
 * Register a model-facing tool that also carries UI metadata. Submission tools
 * use this so a conversation can show the same form view, while the opener
 * remains the only no-effect entry point.
 */
export function registerAppAwareTool<Input extends z.ZodObject<z.ZodRawShape>>(
  server: McpServer,
  name: string,
  config: {
    title?: string;
    description: string;
    inputSchema: Input;
    outputSchema: z.ZodType;
    annotations?: Record<string, unknown>;
    _meta: Record<string, unknown> & { ui: { resourceUri: string } };
  },
  callback: (input: z.infer<Input>, ctx: ServerContext) => unknown,
): void {
  extApps.registerAppTool(
    server,
    name,
    config,
    callback as unknown as (args: Record<string, unknown>, ctx: unknown) => unknown,
  );
}

export type ReadViewKind = Exclude<AppView, "form">;
