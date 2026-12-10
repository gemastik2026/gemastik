import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module";
import type { AppConfig } from "./config/configuration";
import { configureApp } from "./app.setup";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService).getOrThrow<AppConfig>("app");

  configureApp(app);
  app.enableShutdownHooks();

  await app.listen(config.API_PORT, "0.0.0.0");
  process.stdout.write(`Dukcapil API listening on port ${String(config.API_PORT)}\n`);
}

void bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
