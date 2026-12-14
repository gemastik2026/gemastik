#!/usr/bin/env node
/**
 * Build every compose service one at a time. Building all targets in parallel
 * makes the container npm registry connection time out on constrained hosts;
 * a sequential build with retries keeps the release check deterministic while
 * still reusing Docker layer cache.
 */
import process from "node:process";
import { spawnSync } from "node:child_process";

const envFile = process.env.COMPOSE_ENV_FILE || ".env.example";
const compose = ["compose", "-f", "compose.yml", "--env-file", envFile];

function run(args, options = {}) {
  return spawnSync("docker", args, { encoding: "utf8", ...options });
}

const listed = run([...compose, "config", "--services"]);
if (listed.status !== 0) {
  process.stderr.write(listed.stderr || "Unable to list compose services.\n");
  process.exit(listed.status ?? 1);
}
const services = listed.stdout
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

let failed = false;
for (const service of services) {
  let status = 1;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    process.stdout.write(`\n=== build ${service} (attempt ${String(attempt)}) ===\n`);
    const result = run([...compose, "build", service], { stdio: "inherit" });
    status = result.status ?? 1;
    if (status === 0) break;
    if (attempt < 3) {
      process.stdout.write(`Build ${service} failed; retrying.\n`);
    }
  }
  if (status !== 0) {
    process.stderr.write(`Build failed for ${service}.\n`);
    failed = true;
    break;
  }
}

process.exit(failed ? 1 : 0);
