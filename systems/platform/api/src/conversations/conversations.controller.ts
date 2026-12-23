import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { isSecureAppUrl, type AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { Public } from "../auth/decorators";
import { ConversationsService } from "./conversations.service";
import { turnRequestSchema } from "./contracts";
import { cookieAttributes, generateBindingToken, hmacBinding, readCookie } from "./binding";

@Controller("gov-agent/conversations")
export class ConversationsController {
  private readonly config: AppConfig;

  constructor(
    private readonly conversations: ConversationsService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private binding(request: Request): string | undefined {
    const token = readCookie(request.header("cookie"), this.config.CITIZEN_COOKIE_NAME);
    if (!token) return undefined;
    return hmacBinding(token, this.config.GOV_AGENT_COOKIE_HASH_KEY);
  }

  private setBinding(response: Response, token: string) {
    response.cookie(
      this.config.CITIZEN_COOKIE_NAME,
      token,
      cookieAttributes({
        name: this.config.CITIZEN_COOKIE_NAME,
        secure: isSecureAppUrl(this.config.APP_URL),
        maxAgeSeconds: 86_400,
      }),
    );
  }

  @Public()
  @Post()
  @HttpCode(201)
  async create(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const existing = this.binding(request);
    if (existing) {
      const view = await this.conversations.createConversation(existing);
      return view;
    }
    const { token, hash } = generateBindingToken(this.config.GOV_AGENT_COOKIE_HASH_KEY);
    const view = await this.conversations.createConversation(hash);
    this.setBinding(response, token);
    return view;
  }

  @Public()
  @Post("current")
  @HttpCode(201)
  async current(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const existing = this.binding(request);
    if (!existing) {
      const { token, hash } = generateBindingToken(this.config.GOV_AGENT_COOKIE_HASH_KEY);
      const view = await this.conversations.resumeConversation(hash);
      this.setBinding(response, token);
      return view;
    }
    return this.conversations.resumeConversation(existing);
  }

  @Public()
  @Get("current")
  async getCurrent(@Req() request: Request) {
    const binding = this.binding(request);
    if (!binding) throw new AppError(401, "UNAUTHORIZED");
    return this.conversations.resumeConversation(binding);
  }

  @Public()
  @Delete("current")
  @HttpCode(200)
  async reset(@Req() request: Request) {
    const binding = this.binding(request);
    if (!binding) throw new AppError(401, "UNAUTHORIZED");
    return this.conversations.newConversation(binding);
  }

  @Public()
  @Get(":conversationId")
  async get(@Param("conversationId") conversationId: string, @Req() request: Request) {
    const binding = this.binding(request);
    if (!binding) throw new AppError(401, "UNAUTHORIZED");
    return this.conversations.getConversation(conversationId, binding);
  }

  @Public()
  @Get(":conversationId/services")
  async services(
    @Param("conversationId") conversationId: string,
    @Query("query") query: unknown,
    @Req() request: Request,
  ) {
    const binding = this.binding(request);
    if (!binding) throw new AppError(401, "UNAUTHORIZED");
    const queryText = typeof query === "string" ? query.slice(0, 200) : "";
    return this.conversations.searchServices({
      conversationId,
      bindingHash: binding,
      query: queryText,
    });
  }

  @Public()
  @Delete(":conversationId")
  @HttpCode(200)
  async remove(@Param("conversationId") conversationId: string, @Req() request: Request) {
    const binding = this.binding(request);
    if (!binding) throw new AppError(401, "UNAUTHORIZED");
    await this.conversations.deleteConversation(conversationId, binding);
    return { ok: true };
  }

  @Public()
  @Post(":conversationId/turns")
  async turns(
    @Param("conversationId") conversationId: string,
    @Body() body: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const binding = this.binding(request);
    if (!binding) throw new AppError(401, "UNAUTHORIZED");
    const parsed = turnRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(400, "INVALID_REQUEST", parsed.error.issues);
    }

    const correlationId = crypto.randomUUID();
    const abort = new AbortController();
    request.on("close", () => {
      abort.abort();
    });

    response.status(200);
    response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Correlation-Id", correlationId);
    response.flushHeaders();

    try {
      await this.conversations.runTurn({
        conversationId,
        bindingHash: binding,
        request: parsed.data,
        correlationId,
        signal: abort.signal,
        write: (chunk) => response.write(chunk),
        flush: async () =>
          new Promise<void>((resolve) => {
            const flushable = response as Response & { flush?: (() => void) | undefined };
            if (typeof flushable.flush === "function") {
              flushable.flush();
              resolve();
            } else {
              setImmediate(resolve);
            }
          }),
      });
    } finally {
      if (!response.writableEnded) response.end();
    }
  }
}
