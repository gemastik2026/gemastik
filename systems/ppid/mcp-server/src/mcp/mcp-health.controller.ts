import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { PpidClient } from "../ppid/client.js";

@Controller()
export class McpHealthController {
  constructor(private readonly client: PpidClient) {}

  @Get("healthz")
  healthz() {
    return { status: "ok" };
  }

  @Get("readyz")
  async readyz(@Res({ passthrough: true }) response: Response) {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, 5_000);
    try {
      const ready = await this.client.ready(controller.signal);
      if (!ready) {
        response.status(503);
        return { status: "unavailable" };
      }
      return { status: "ready" };
    } finally {
      clearTimeout(timeout);
    }
  }
}
