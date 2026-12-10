import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { InstitutionApiClient } from "../institution/client";

@Controller()
export class HealthController {
  constructor(private readonly client: InstitutionApiClient) {}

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
      if (!(await this.client.ready(controller.signal))) {
        response.status(503);
        return { status: "unavailable" };
      }
      return { status: "ready" };
    } catch {
      response.status(503);
      return { status: "unavailable" };
    } finally {
      clearTimeout(timeout);
    }
  }
}
