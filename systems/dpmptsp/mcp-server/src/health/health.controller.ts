import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import type { InstitutionClient } from "../institution/server";
import { INSTITUTION_CLIENT } from "../mcp/tokens";

@Controller()
export class HealthController {
  constructor(@Inject(INSTITUTION_CLIENT) private readonly client: InstitutionClient) {}

  @Get("healthz")
  healthz() {
    return { status: "ok" };
  }

  @Get("readyz")
  async readyz() {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, 5_000);
    try {
      if (!(await this.client.ready(controller.signal))) {
        throw new ServiceUnavailableException({ status: "unavailable" });
      }
      return { status: "ready" };
    } catch {
      throw new ServiceUnavailableException({ status: "unavailable" });
    } finally {
      clearTimeout(timeout);
    }
  }
}
