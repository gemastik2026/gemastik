import { Controller, Delete, Get, Post, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { Public } from "../auth/decorators";
import { hmacBinding, readCookie } from "./binding";
import { FormDraftsService } from "./agent/form-drafts.service";

/**
 * MCP Apps resource/draft connection owned by the Gov-Agent platform.
 *
 * The institution serves the UI resource through its MCP connection. Because
 * the draft belongs to the platform, this adapter is the connection the host
 * discovers the resource and the app-only draft tools from. Every request is
 * bound to the citizen session server-side; the iframe never receives an API
 * token or a connection credential.
 */
export const FORM_APP_RESOURCE_MIME = "text/html;profile=mcp-app";
export const FORM_APP_VISIBILITY_META = { ui: { visibility: ["app"] } } as const;

const saveSchema = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    changeId: z.string().min(1).max(120),
    changes: z
      .array(
        z
          .object({
            fieldKey: z.string().min(1).max(200),
            value: z.union([z.string().max(20_000), z.number(), z.boolean(), z.null()]),
          })
          .strict(),
      )
      .max(50)
      .default([]),
    documents: z
      .array(
        z
          .object({
            fieldKey: z.string().min(1).max(80),
            attachmentId: z.uuid().nullable(),
          })
          .strict(),
      )
      .max(20)
      .default([]),
  })
  .strict();

function safeDraftState(view: Record<string, unknown>): Record<string, unknown> {
  // The app-only read tool is consumed by the iframe, which needs the same
  // values the citizen already sees. Sensitive values are not repeated in the
  // human-readable text summary below.
  return { form: view };
}

function textSummary(view: Record<string, unknown>): string {
  const definition =
    view.definition && typeof view.definition === "object"
      ? (view.definition as { serviceName?: unknown })
      : undefined;
  const serviceName =
    typeof definition?.serviceName === "string" ? definition.serviceName : "layanan";
  const status = typeof view.status === "string" ? view.status : "active";
  const revision = typeof view.revision === "number" ? String(view.revision) : "0";
  return `Formulir ${serviceName} ${status} pada revisi ${revision}.`;
}

export type FormMcpDraftSource = Pick<FormDraftsService, "get" | "patch" | "appResource">;

export function createFormMcpServer(input: {
  drafts: FormMcpDraftSource;
  conversationId: string;
  draftId: string;
  bindingHash: string;
  initial: Record<string, unknown>;
}): McpServer {
  const { drafts, conversationId, draftId, bindingHash, initial } = input;
  const resourceUri =
    typeof (initial.definition as { uiResource?: unknown } | undefined)?.uiResource === "string"
      ? (initial.definition as { uiResource: string }).uiResource
      : null;
  const server = new McpServer(
    { name: "gov-agent-form-adapter", version: "1.0.0" },
    {
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false },
      },
    },
  );

  server.registerTool(
    "read_form_draft",
    {
      title: "Baca draf formulir",
      description:
        "Baca state draf yang menjadi milik sesi warga ini. Hanya tersedia untuk aplikasi formulir.",
      inputSchema: z.object({}).strict().shape,
      outputSchema: { form: z.record(z.string(), z.unknown()) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: FORM_APP_VISIBILITY_META,
    },
    async () => {
      const view = await drafts.get({ conversationId, draftId, bindingHash });
      return {
        structuredContent: safeDraftState(view),
        content: [{ type: "text" as const, text: textSummary(view) }],
      };
    },
  );

  server.registerTool(
    "save_form_draft",
    {
      title: "Simpan draf formulir",
      description:
        "Simpan perubahan kolom formulir warga melalui validasi Platform API. Hanya tersedia untuk aplikasi formulir.",
      inputSchema: saveSchema.shape,
      outputSchema: { form: z.record(z.string(), z.unknown()) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      _meta: FORM_APP_VISIBILITY_META,
    },
    async (args) => {
      const parsed = saveSchema.parse(args);
      const view = await drafts.patch({
        conversationId,
        draftId,
        bindingHash,
        ...parsed,
      });
      return {
        structuredContent: safeDraftState(view),
        content: [{ type: "text" as const, text: "Isian tersimpan." }],
      };
    },
  );

  if (resourceUri) {
    server.registerResource(
      "Formulir layanan",
      resourceUri,
      {
        title: "Formulir layanan",
        description: "Aplikasi formulir yang disajikan oleh instansi.",
        mimeType: FORM_APP_RESOURCE_MIME,
      },
      async () => {
        const resource = await drafts.appResource({
          conversationId,
          draftId,
          bindingHash,
        });
        return {
          contents: [
            {
              uri: resource.uri,
              mimeType: FORM_APP_RESOURCE_MIME,
              text: resource.html,
            },
          ],
        };
      },
    );
  }
  return server;
}

@Controller("gov-agent/mcp/:conversationId/:draftId")
export class FormMcpController {
  private readonly config: AppConfig;

  constructor(
    private readonly drafts: FormDraftsService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private binding(request: Request): string {
    const token = readCookie(request.header("cookie"), this.config.CITIZEN_COOKIE_NAME);
    if (!token) {
      throw new AppError(401, "UNAUTHORIZED");
    }
    return hmacBinding(token, this.config.GOV_AGENT_COOKIE_HASH_KEY);
  }

  private async handle(request: Request, response: Response): Promise<void> {
    const value = (input: string | string[]): string =>
      Array.isArray(input) ? (input[0] ?? "") : input;
    const conversationId = value(request.params.conversationId);
    const draftId = value(request.params.draftId);
    const bindingHash = this.binding(request);
    const initial = await this.drafts.get({ conversationId, draftId, bindingHash });
    const server = createFormMcpServer({
      drafts: this.drafts,
      conversationId,
      draftId,
      bindingHash,
      initial,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    await transport.handleRequest(request, response, request.body);
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }

  @Public()
  @Post()
  async post(@Req() request: Request, @Res() response: Response): Promise<void> {
    await this.handle(request, response);
  }

  @Public()
  @Get()
  async get(@Req() request: Request, @Res() response: Response): Promise<void> {
    await this.handle(request, response);
  }

  @Public()
  @Delete()
  async remove(@Req() request: Request, @Res() response: Response): Promise<void> {
    await this.handle(request, response);
  }
}
