import { readFileSync } from "node:fs";

const ROOT = new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function loadEnv(): Record<string, string> {
  try {
    const entries: Array<[string, string]> = readFileSync(`${ROOT}.env`, "utf8")
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1).trim()];
      });
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}

const file = loadEnv();
const env: Record<string, string | undefined> = { ...file, ...process.env };

export const ROOT_URL = ROOT;

function port(name: string, fallback: string): string {
  const value = env[name];
  return value && /^\d+$/.test(value) ? value : fallback;
}

export const APP_ORIGIN = env["APP_URL"] || `http://localhost:${port("PLATFORM_WEB_PORT", "3000")}`;
export const API_BASE =
  env["ACCEPTANCE_API_BASE"] || `http://127.0.0.1:${port("PLATFORM_API_PORT", "4000")}/api`;
export const PPID_API_BASE =
  env["PPID_API_BASE"] || `http://127.0.0.1:${port("PPID_API_HOST_PORT", "8000")}`;
export const PPID_MCP_BASE =
  env["PPID_MCP_BASE"] || `http://127.0.0.1:${port("PPID_MCP_PORT", "8001")}`;
export const DUKCAPIL_API_BASE =
  env["DUKCAPIL_API_BASE"] || `http://127.0.0.1:${port("DUKCAPIL_API_HOST_PORT", "8100")}`;
export const PPID_DB_CONTAINER =
  env["PPID_DB_CONTAINER"] || `${env["COMPOSE_PROJECT_NAME"] || "gemastik"}-ppid-db-1`;

export const PLATFORM_DB = {
  host: env["ACCEPTANCE_DB_HOST"] || "127.0.0.1",
  port: Number(port("PLATFORM_DB_PORT", "5432")),
  user: env["POSTGRES_USER"] || "govagent",
  password: env["POSTGRES_PASSWORD"] || "govagent",
  database: env["POSTGRES_DB"] || "govagent",
};

export { env };
