import { Body, Controller, Delete, Get, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { McpGateway } from "./mcp.gateway.js";
import { McpAuthGuard, McpOriginGuard, McpRateLimitGuard } from "./mcp.guards.js";

@Controller("mcp")
@UseGuards(McpOriginGuard, McpAuthGuard, McpRateLimitGuard)
export class McpController {
  constructor(private readonly gateway: McpGateway) {}

  @Post()
  async post(
    @Req() request: Request,
    @Res() response: Response,
    @Body() body: unknown,
  ): Promise<void> {
    await this.gateway.handlePost(request, response, body);
  }

  @Get()
  async get(@Req() request: Request, @Res() response: Response): Promise<void> {
    await this.gateway.handleExisting(request, response, undefined);
  }

  @Delete()
  async delete(@Req() request: Request, @Res() response: Response): Promise<void> {
    await this.gateway.handleExisting(request, response, undefined);
  }
}
