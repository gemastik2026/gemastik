#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { z } from "zod";

const portSchema = z
  .object({
    target: z.number().optional(),
  })
  .loose();

const serviceSchema = z
  .object({
    build: z
      .object({
        context: z.string(),
        dockerfile: z.string(),
        target: z.string().optional(),
      })
      .loose()
      .optional(),
    environment: z.record(z.string(), z.unknown()).optional(),
    volumes: z
      .array(
        z
          .object({
            type: z.string().optional(),
            source: z.unknown().optional(),
          })
          .loose(),
      )
      .optional(),
    ports: z.array(portSchema).optional(),
  })
  .loose();

const composeSchema = z
  .object({
    name: z.string().optional(),
    services: z.record(z.string(), serviceSchema).optional(),
  })
  .loose();

const [configPath] = process.argv.slice(2);
const development = process.argv.includes("--development");

if (!configPath) {
  throw new Error(
    "usage: node scripts/verify-compose-paths.ts <compose-config.json> [--development]",
  );
}

const parsed: unknown = JSON.parse(fs.readFileSync(configPath, "utf8"));
const config = composeSchema.parse(parsed);
const failures: string[] = [];

for (const [serviceName, service] of Object.entries(config.services ?? {})) {
  if (service.build) {
    const context = service.build.context;
    const dockerfile = path.resolve(context, service.build.dockerfile);
    if (!fs.existsSync(context)) {
      failures.push(`${serviceName}: build context does not exist: ${context}`);
    }
    if (!fs.existsSync(dockerfile)) {
      failures.push(`${serviceName}: Dockerfile does not exist: ${dockerfile}`);
    }
  }

  for (const volume of service.volumes ?? []) {
    if (
      volume.type === "bind" &&
      typeof volume.source === "string" &&
      !fs.existsSync(volume.source)
    ) {
      failures.push(`${serviceName}: bind source does not exist: ${volume.source}`);
    }
  }
}

const platformWeb = config.services?.["platform-web"];
if (platformWeb) {
  const mode = development ? "development" : "production";
  if (platformWeb.build?.target !== mode || platformWeb.environment?.["NODE_ENV"] !== mode) {
    failures.push(`platform-web must use the ${mode} build target and NODE_ENV=${mode}`);
  }
}

if (development && config.services?.["ppid-web"]) {
  const ports = (config.services["ppid-web"].ports ?? []).map((port) => port.target);
  if (ports.length !== 1 || ports[0] !== 5173) {
    failures.push(
      `ppid-web: development must expose only container port 5173, found: ${ports.join(", ")}`,
    );
  }
}

if (!development) {
  for (const serviceName of ["ppid-api", "ppid-mcp-server"]) {
    const ports = config.services?.[serviceName]?.ports ?? [];
    if (ports.length > 0) {
      failures.push(`${serviceName}: production must not publish host ports`);
    }
  }
}

if (config.name === "ppid") {
  for (const service of ["ppid-db", "ppid-web", "ppid-api", "ppid-mcp-server"]) {
    if (!config.services?.[service]) failures.push(`ppid: missing ${service}`);
  }
}

if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
