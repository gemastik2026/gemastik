#!/usr/bin/env node

import process from "node:process";
import { spawnSync } from "node:child_process";

const envFile = process.env.COMPOSE_ENV_FILE || ".env.example";
const result = spawnSync(
  "docker",
  ["compose", "-f", "compose.yml", "--env-file", envFile, "build"],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
