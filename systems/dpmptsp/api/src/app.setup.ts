import { ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import express from "express";
import { ApiExceptionFilter } from "./common/api-exception.filter";
import { validationExceptionFactory } from "./common/validation";
import type { AppConfig } from "./config/configuration";

export function configureApp(app: NestExpressApplication): AppConfig {
  const config = app.get(ConfigService).getOrThrow<AppConfig>("app");
  app.use(cookieParser());
  app.use(express.json({ limit: "24mb" }));
  app.enableCors({
    origin: config.adminOrigins,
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
      exceptionFactory: validationExceptionFactory,
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
  return config;
}
