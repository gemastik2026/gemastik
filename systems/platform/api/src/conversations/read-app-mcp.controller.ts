import { Controller, Delete, Get, Post, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { Public } from "../auth/decorators";
import { hmacBinding, readCookie } from "./binding";
import { McpAppSessionService, type ReadAppState } from "./agent/mcp-app-session.service";

const READ_APP_RESOURCE_MIME = "text/html;profile=mcp-app";
const APP_VISIBILITY_META = { ui: { visibility: ["app"] } } as const;

const stateInputSchema = z
  .object({
    ticket_number: z.string().min(1).max(50).optional(),
    nik: z.string().min(1).max(32).optional(),
    page: z.number().int().min(1).max(100).optional(),
    page_size: z.number().int().min(1).max(10).optional(),
  })
  .strict();

export function createReadAppMcpServer(input: {
  app: McpAppSessionService;
  conversationId: string;
  bindingHash: string;
  openerTool: string;
  resourceUri: string;
  title: string;
}): McpServer {
  const server = new McpServer(
    { name: "gov-agent-read-app-adapter", version: "1.0.0" },
    {
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false },
      },
    },
  );

  server.registerTool(
    "read_app_state",
    {
      title: "Baca data aplikasi",
      description: "Baca status untuk sesi warga ini. Hanya untuk aplikasi.",
      inputSchema: stateInputSchema,
      outputSchema: z.object({ state: z.record(z.string(), z.unknown()) }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      _meta: APP_VISIBILITY_META,
    },
    async (args) => {
      const parsedArgs = stateInputSchema.parse(args);
      const state: ReadAppState = await input.app.state({
        conversationId: input.conversationId,
        bindingHash: input.bindingHash,
        openerTool: input.openerTool,
        args: parsedArgs,
      });
      return {
        structuredContent: { state },
        content: [{ type: "text" as const, text: `Status data: ${state.status}.` }],
      };
    },
  );

  server.registerResource(
    "Aplikasi layanan",
    input.resourceUri,
    {
      title: input.title,
      description: "Aplikasi baca yang disajikan oleh instansi.",
      mimeType: READ_APP_RESOURCE_MIME,
    },
    async () => {
      const resource = await input.app.resource({
        conversationId: input.conversationId,
        bindingHash: input.bindingHash,
        openerTool: input.openerTool,
      });
      return {
        contents: [
          {
            uri: resource.uri,
            mimeType: READ_APP_RESOURCE_MIME,
            text: resource.html,
          },
        ],
      };
    },
  );

  return server;
}

@Controller("gov-agent/mcp-app/:conversationId/:openerTool")
export class ReadAppMcpController {
  private readonly config: AppConfig;

  constructor(
    private readonly app: McpAppSessionService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private binding(request: Request): string {
    const token = readCookie(request.header("cookie"), this.config.CITIZEN_COOKIE_NAME);
    if (!token) throw new AppError(401, "UNAUTHORIZED");
    return hmacBinding(token, this.config.GOV_AGENT_COOKIE_HASH_KEY);
  }

  private async handle(request: Request, response: Response): Promise<void> {
    const value = (input: string | string[]): string =>
      decodeURIComponent(Array.isArray(input) ? (input[0] ?? "") : input);
    const conversationId = value(requiredValue(request.params["conversationId"]));
    const openerTool = value(requiredValue(request.params["openerTool"]));
    const bindingHash = this.binding(request);
    const description = await this.app.describe({
      conversationId,
      bindingHash,
      openerTool,
    });
    const server = createReadAppMcpServer({
      app: this.app,
      conversationId,
      bindingHash,
      openerTool,
      resourceUri: description.app.resourceUri,
      title: description.title,
    });
    const transport = new NodeStreamableHTTPServerTransport({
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

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
