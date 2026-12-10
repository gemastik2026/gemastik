import { Controller, Get, Logger, Res } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type { Response } from "express";
import { DataSource } from "typeorm";
import { Public } from "../auth/decorators";
import { StorageService } from "../storage/storage.service";

@Controller("health")
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  @Public()
  @Get()
  async health(@Res({ passthrough: true }) response: Response) {
    const startedAt = Date.now();

    const databaseStartedAt = Date.now();
    let database: "ok" | "unavailable" = "ok";
    try {
      await this.dataSource.query("select 1");
    } catch (error) {
      this.logger.error(
        `Database health check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      database = "unavailable";
    }
    const databaseLatencyMs = Date.now() - databaseStartedAt;

    const storageStartedAt = Date.now();
    const storageReady = await this.storage.ready();
    const storageLatencyMs = Date.now() - storageStartedAt;

    const healthy = database === "ok" && storageReady;
    if (!healthy) response.status(503);
    return {
      status: healthy ? "ok" : "degraded",
      database,
      databaseLatencyMs,
      storage: storageReady ? "ok" : "unavailable",
      storageLatencyMs,
      latencyMs: Date.now() - startedAt,
    };
  }
}
