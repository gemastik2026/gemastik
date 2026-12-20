import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import cookieParser from "cookie-parser";
import { ValidationPipe } from "@nestjs/common";
import { AppModule } from "./app.module";
import type { AppConfig } from "./config/configuration";
import { ApiExceptionFilter } from "./common/api-exception.filter";
import { AuthGuard } from "./auth/auth.guard";
import { OriginGuard } from "./auth/origin.guard";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService).getOrThrow<AppConfig>("app");

  app.use(cookieParser());
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: false,
      forbidUnknownValues: true,
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useGlobalGuards(app.get(AuthGuard), app.get(OriginGuard));
  app.enableShutdownHooks();

  await app.listen(config.API_PORT);
  process.stdout.write(`GovAgent platform API listening on port ${String(config.API_PORT)}\n`);
}

void bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
