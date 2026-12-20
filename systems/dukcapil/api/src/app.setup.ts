import { ValidationPipe, type INestApplication, type ValidationError } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import cookieParser from "cookie-parser";
import type { AppConfig } from "./config/configuration";
import { ApiExceptionFilter } from "./common/api-exception.filter";
import { HttpException } from "@nestjs/common";

export function validationDetails(errors: ValidationError[], parent: string[] = []) {
  const details: Array<{ loc: string[]; msg: string; type: string }> = [];
  for (const error of errors) {
    const path = [...parent, error.property];
    const messages = Object.values(error.constraints ?? {});
    if (messages.length > 0) {
      details.push({
        loc: ["body", ...path],
        msg: messages[0] ?? "Nilai tidak valid",
        type: "value_error",
      });
    }
    if (error.children && error.children.length > 0) {
      details.push(...validationDetails(error.children, path));
    }
  }
  return details;
}

export function configureApp(app: INestApplication): void {
  const config = app.get(ConfigService).getOrThrow<AppConfig>("app");
  app.use(cookieParser());
  app.enableCors({
    origin: config.DUKCAPIL_ADMIN_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Accept"],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      errorHttpStatusCode: 422,
      exceptionFactory: (errors: ValidationError[]) =>
        new HttpException({ detail: validationDetails(errors) }, 422),
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
}
