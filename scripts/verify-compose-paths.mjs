import fs from "node:fs";
import path from "node:path";

const [configPath] = process.argv.slice(2);
const development = process.argv.includes("--development");

if (!configPath) {
  throw new Error("usage: node scripts/verify-compose-paths.mjs <compose-config.json>");
}

const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const failures = [];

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
    if (volume.type === "bind" && !fs.existsSync(volume.source)) {
      failures.push(`${serviceName}: bind source does not exist: ${volume.source}`);
    }
  }
}

if (config.services?.["platform-web"]) {
  const platformEnvironment = config.services["platform-web"].environment ?? {};
  for (const variable of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_SECRET_KEY",
    "APP_URL",
  ]) {
    if (!(variable in platformEnvironment)) {
      failures.push(`platform-web: missing required environment variable: ${variable}`);
    }
  }
  if (platformEnvironment.OLLAMA_MODEL !== "gemma4:31b") {
    failures.push(
      `platform-web: OLLAMA_MODEL must be gemma4:31b, found: ${platformEnvironment.OLLAMA_MODEL ?? "<missing>"}`,
    );
  }
}

if (
  config.services?.["platform-knowledge-worker"]
  && config.services["platform-knowledge-worker"].environment?.OLLAMA_MODEL !== "gemma4:31b"
) {
  failures.push(
    `platform-knowledge-worker: OLLAMA_MODEL must be gemma4:31b, found: ${
      config.services["platform-knowledge-worker"].environment?.OLLAMA_MODEL ?? "<missing>"
    }`,
  );
}

if (development && config.services?.["ppid-web"]) {
  const ppidWebPorts = (config.services?.["ppid-web"]?.ports ?? []).map((port) => port.target);
  if (ppidWebPorts.length !== 1 || ppidWebPorts[0] !== 5173) {
    failures.push(`ppid-web: development must expose only container port 5173, found: ${ppidWebPorts.join(", ")}`);
  }
}

if (development && config.services?.["platform-web"]) {
  const platformWeb = config.services["platform-web"];
  const environment = platformWeb.environment ?? {};
  const nextCacheVolume = (platformWeb.volumes ?? []).find(
    (volume) => volume.target === "/usr/src/app/systems/platform/web/.next",
  );
  if (platformWeb.network_mode !== "host") {
    failures.push("platform-web: development must use host networking for the loopback-only Ollama tunnel");
  }
  if ((platformWeb.ports ?? []).length !== 0) {
    failures.push("platform-web: development host networking must not publish duplicate ports");
  }
  if (environment.OLLAMA_BASE_URL !== "http://127.0.0.1:11434") {
    failures.push("platform-web: development must use the loopback Ollama tunnel");
  }
  if (environment.PLATFORM_MCP_RUNTIME_URL !== "http://127.0.0.1:3100") {
    failures.push("platform-web: development host networking must reach MCP through its published loopback port");
  }
  if (nextCacheVolume?.type !== "volume") {
    failures.push("platform-web: development must isolate the container .next cache from the host bind mount");
  }
}

if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
