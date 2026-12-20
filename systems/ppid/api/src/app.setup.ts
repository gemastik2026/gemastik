import { ValidationPipe, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import cookieParser from "cookie-parser";
import type { AppConfig } from "./config/configuration";
import { ApiExceptionFilter } from "./common/api-exception.filter";
import { PpidHttpError } from "./common/errors";
import { UploadsService } from "./uploads/uploads.service";

type BodyParserApplication = INestApplication & {
  useBodyParser(
    parser: "json" | "urlencoded",
    options: { limit?: string; extended?: boolean },
  ): unknown;
};

function hasBodyParser(app: INestApplication): app is BodyParserApplication {
  return "useBodyParser" in app;
}

export async function configureApp(app: INestApplication): Promise<void> {
  const config = app.get(ConfigService).getOrThrow<AppConfig>("app");

  app.use(cookieParser());
  if (hasBodyParser(app)) {
    app.useBodyParser("json", { limit: "25mb" });
    app.useBodyParser("urlencoded", { extended: true, limit: "25mb" });
  }
  app.enableCors({
    origin: config.CORS_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: false,
      forbidUnknownValues: true,
      exceptionFactory: (errors) => {
        const messages = errors.flatMap((error) =>
          Object.values(error.constraints ?? {}).map((message) => ({
            msg: message,
            loc: ["body", error.property],
          })),
        );
        return new PpidHttpError(422, messages);
      },
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();

  await app.get(UploadsService).ensureRoot();
}
