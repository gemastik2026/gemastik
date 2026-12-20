import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "vitest";
import { AppModule } from "../../src/app.module";
import { WorkerModule } from "../../src/workers/worker.module";
import { HealthController } from "../../src/health/health.controller";
import { McpService } from "../../src/mcp/mcp.service";
import { KnowledgeWorkerService } from "../../src/workers/knowledge-worker.service";
import { StorageService } from "../../src/storage/storage.service";
import { DataSource } from "typeorm";

const url = process.env["DATABASE_URL_TEST"];

describe.skipIf(!url)("Nest application and worker dependency graph", () => {
  it("compiles both root modules with an isolated PostgreSQL connection", async () => {
    vi.stubEnv("DATABASE_URL", url);
    try {
      const api = await Test.createTestingModule({ imports: [AppModule] }).compile();
      try {
        expect(api.get(HealthController)).toBeInstanceOf(HealthController);
        expect(api.get(McpService)).toBeInstanceOf(McpService);
        expect(api.get(DataSource).isInitialized).toBe(true);
      } finally {
        await api.close();
      }
      const worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
      try {
        expect(worker.get(KnowledgeWorkerService)).toBeInstanceOf(KnowledgeWorkerService);
        expect(worker.get(StorageService)).toBeInstanceOf(StorageService);
        expect(worker.get(DataSource).isInitialized).toBe(true);
      } finally {
        await worker.close();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
