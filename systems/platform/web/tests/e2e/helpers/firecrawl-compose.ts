import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";

const execFileAsync = promisify(execFile);
const platform = resolve(process.cwd(), "..");
const files = [
  "-f",
  resolve(platform, "compose.yml"),
  "-f",
  resolve(platform, "compose.firecrawl-e2e.yml"),
];

export async function setFirecrawlService(
  service: "firecrawl-api" | "firecrawl-playwright",
  action: "start" | "stop",
) {
  if (process.env.NODE_ENV !== "test" || process.env.RUN_FIRECRAWL_E2E !== "true") {
    throw new Error("Firecrawl Compose control requires the explicit E2E gates.");
  }
  await execFileAsync("docker", ["compose", ...files, action, service], {
    env: process.env,
  });
}
