import { Controller, Delete, Get, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { McpBearerGuard } from "./mcp-bearer.guard";
import { McpOriginGuard } from "./mcp-origin.guard";
import { McpRateLimitGuard } from "./mcp-rate-limit.guard";
import { McpSessionService } from "./mcp-session.service";

@Controller("mcp")
@UseGuards(McpOriginGuard, McpBearerGuard, McpRateLimitGuard)
export class McpController {
  constructor(private readonly sessions: McpSessionService) {}

  @Post()
  @HttpCode(200)
  post(@Req() request: Request, @Res() response: Response): Promise<void> {
    return this.sessions.handlePost(request, response);
  }

  @Get()
  get(@Req() request: Request, @Res() response: Response): Promise<void> {
    return this.sessions.handleSession(request, response);
  }

  @Delete()
  delete(@Req() request: Request, @Res() response: Response): Promise<void> {
    return this.sessions.handleSession(request, response);
  }
}
