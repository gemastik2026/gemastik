import { Controller, Get, Res } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type { Response } from "express";
import { DataSource } from "typeorm";
import { Public } from "../auth/decorators";
import { StorageService } from "../storage/storage.service";

@Controller("health")
export class HealthController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  @Public()
  @Get()
  async health(@Res({ passthrough: true }) response: Response) {
    const startedAt = Date.now();
    let database: "ok" | "unavailable" = "ok";
    try {
      await this.dataSource.query("select 1");
    } catch {
      database = "unavailable";
    }
    const storageReady = await this.storage.ready();
    const healthy = database === "ok" && storageReady;
    if (!healthy) response.status(503);
    return {
      status: healthy ? "ok" : "degraded",
      database,
      storage: storageReady ? "ok" : "unavailable",
      latencyMs: Date.now() - startedAt,
    };
  }
}
