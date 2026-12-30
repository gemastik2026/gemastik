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
    const onClose = () => {
      if (!response.writableFinished) abort.abort();
    };
    const onError = () => {
      abort.abort();
    };
    response.once("close", onClose);
    response.once("error", onError);
    request.once("aborted", onClose);

    response.status(200);
    response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    response.setHeader("Cache-Control", "private, no-store, no-transform");
    response.setHeader("X-Accel-Buffering", "no");
    response.setHeader("X-Correlation-Id", correlationId);
    response.flushHeaders();

    const queue: string[] = [];
    const waiters: Array<() => void> = [];
    let blocked = false;
    let closed = false;
    const drainState: { cleanup: (() => void) | null } = { cleanup: null };
    const notifyFlush = () => {
      if (blocked || (queue.length > 0 && !closed)) return;
      while (waiters.length > 0) waiters.shift()?.();
    };
    const pump = () => {
      if (blocked || closed) return;
      while (queue.length > 0) {
        const chunk = queue.shift();
        if (chunk === undefined) break;
        const writable = response.write(chunk);
        if (!writable) {
          blocked = true;
          const resume = () => {
            blocked = false;
            cleanup();
            pump();
            notifyFlush();
          };
          const fail = () => {
            blocked = false;
            queue.length = 0;
            closed = true;
            cleanup();
            notifyFlush();
          };
          const cleanup = () => {
            response.off("drain", resume);
            response.off("close", fail);
            response.off("error", fail);
            drainState.cleanup = null;
          };
          drainState.cleanup = cleanup;
          response.once("drain", resume);
          response.once("close", fail);
          response.once("error", fail);
          return;
        }
      }
      notifyFlush();
    };
    const write = (chunk: string) => {
      if (closed || response.writableEnded) return;
      queue.push(chunk);
      const maxQueuedBytes = 512 * 1024;
      if (queue.reduce((total, item) => total + item.length, 0) > maxQueuedBytes) {
        abort.abort();
        closed = true;
        queue.length = 0;
        notifyFlush();
        return;
      }
      pump();
    };
    const flush = async () => {
      pump();
      if (queue.length === 0 && !blocked) {
        const flushable = response as Response & { flush?: (() => void) | undefined };
        if (typeof flushable.flush === "function") flushable.flush();
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        return;
      }
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        pump();
      });
      const flushable = response as Response & { flush?: (() => void) | undefined };
      if (typeof flushable.flush === "function") flushable.flush();
    };

    try {
      await this.conversations.runTurn({
        conversationId,
        bindingHash: binding,
        request: parsed.data,
        correlationId,
        signal: abort.signal,
        write,
        flush,
      });
    } finally {
      closed = true;
      queue.length = 0;
      drainState.cleanup?.();
      notifyFlush();
      response.off("close", onClose);
      response.off("error", onError);
      request.off("aborted", onClose);
      if (!response.writableEnded) response.end();
    }
  }
}
