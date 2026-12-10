import { json } from "express";
import type { INestApplication } from "@nestjs/common";

export function configureApp(app: INestApplication): void {
  app.use(json({ limit: "24mb" }));
  app.enableShutdownHooks();
}
