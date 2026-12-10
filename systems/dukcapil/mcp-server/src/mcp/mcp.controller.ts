import { Body, Controller, Delete, Get, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { McpService } from "./mcp.service";
import { McpAuthGuard, OriginGuard, RateLimitGuard } from "../security/guards";

@Controller()
@UseGuards(OriginGuard, McpAuthGuard, RateLimitGuard)
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Post("mcp")
  async post(@Req() request: Request, @Res() response: Response, @Body() body: unknown) {
    await this.mcp.handlePost(request, response, body);
  }

  @Get("mcp")
  async get(@Req() request: Request, @Res() response: Response, @Body() body: unknown) {
    await this.mcp.handleGet(request, response, body);
  }

  @Delete("mcp")
  async remove(@Req() request: Request, @Res() response: Response, @Body() body: unknown) {
    await this.mcp.handleDelete(request, response, body);
  }
}
