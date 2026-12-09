import type { INestApplicationContext } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { AppConfig } from "../config/configuration";
import { WorkerModule } from "./worker.module";

export type WorkerTick = () => Promise<boolean>;

export async function runWorker(
  label: string,
  resolve: (app: INestApplicationContext) => WorkerTick,
): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ["error", "warn", "log"],
  });
  const config = app.get(ConfigService).getOrThrow<AppConfig>("app");
  const tick = resolve(app);
  let stopping = false;
  const shutdown = () => {
    stopping = true;
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.stdout.write(
    `${label} worker started (${config.WORKER_ID ?? "auto"})\n`,
  );
  try {
    while (!stopping) {
      let processed = false;
      try {
        processed = await tick();
      } catch (error) {
        process.stderr.write(
          `${label} worker tick failed: ${
            error instanceof Error
              ? (error.stack ?? error.message)
              : String(error)
          }\n`,
        );
      }
      if (!processed) {
        await new Promise((resolveWait) =>
          setTimeout(resolveWait, config.WORKER_POLL_INTERVAL_MS),
        );
      }
    }
  } finally {
    await app.close();
    process.stdout.write(`${label} worker stopped\n`);
  }
}
