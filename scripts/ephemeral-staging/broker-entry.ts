import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { runBrokerCli } from "./broker-cli.ts";
import { isBrokerCommandName } from "./broker-entry-helpers.ts";

export { isBrokerCommandName };

const ENV_FILE_PATH = "/etc/gemastik-ephemeral/broker.env";
const BROKER_CONFIG_PATH = "/etc/gemastik-ephemeral/broker.json";
const MAX_ENV_FILE_BYTES = 16 * 1024;

export function parseBrokerEnvFile(text: string): Record<string, string> {
  if (Buffer.byteLength(text, "utf8") > MAX_ENV_FILE_BYTES) {
    throw new Error("Berkas environment broker melebihi batas ukuran");
  }
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([A-Z][A-Z0-9_]{1,63})=([A-Za-z0-9+/=._:-]{1,512})$/.exec(line);
    if (!match || match[1] === undefined || match[2] === undefined) {
      throw new Error("Format baris berkas environment broker tidak valid");
    }
    result[match[1]] = match[2];
  }
  return result;
}

export function buildBrokerProcessEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const envFile = baseEnv["GEMASTIK_BROKER_ENV_FILE"] ?? ENV_FILE_PATH;
  if (envFile !== ENV_FILE_PATH) {
    throw new Error("Path berkas environment broker tidak diizinkan");
  }
  const parsed = parseBrokerEnvFile(readFileSync(envFile, "utf8"));
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "LANG", "LC_ALL"]) {
    const value = baseEnv[key];
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  if (!env["PATH"]) env["PATH"] = "/usr/local/bin:/usr/bin:/bin";
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "PATH" || key === "HOME" || key === "LD_PRELOAD" || key === "LD_LIBRARY_PATH") {
      throw new Error(`Variabel ${key} tidak diizinkan di berkas environment broker`);
    }
    env[key] = value;
  }
  env["GEMASTIK_BROKER_CONFIG"] = BROKER_CONFIG_PATH;
  env["HOME"] = "/var/lib/gemastik-supervisor";
  return env;
}

async function main(): Promise<void> {
  const commandName = process.argv[2];
  if (!commandName || !isBrokerCommandName(commandName) || process.argv.length !== 3) {
    process.stderr.write("[broker-entry] Perintah broker tidak dikenal\n");
    process.exitCode = 2;
    return;
  }
  const env = buildBrokerProcessEnv(process.env);
  process.exitCode = await runBrokerCli([commandName], {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env,
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[broker-entry] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
