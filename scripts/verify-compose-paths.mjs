import fs from "node:fs";
import path from "node:path";

const [configPath] = process.argv.slice(2);
const development = process.argv.includes("--development");
const aggregate = process.argv.includes("--aggregate");

if (!configPath) {
  throw new Error("usage: node scripts/verify-compose-paths.mjs <compose-config.json> [--development] [--aggregate]");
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
  if (platformEnvironment.OLLAMA_MODEL !== "gemma4:e2b-it-bf16") {
    failures.push(
      `platform-web: OLLAMA_MODEL must be gemma4:e2b-it-bf16, found: ${platformEnvironment.OLLAMA_MODEL ?? "<missing>"}`,
    );
  }
}

if (
  config.services?.["platform-knowledge-worker"]
  && config.services["platform-knowledge-worker"].environment?.OLLAMA_MODEL !== "gemma4:e2b-it-bf16"
) {
  failures.push(
    `platform-knowledge-worker: OLLAMA_MODEL must be gemma4:e2b-it-bf16, found: ${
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

if (development && aggregate && config.services?.["ppid-mcp-server"]) {
  const mcpPorts = (config.services["ppid-mcp-server"]?.ports ?? []).map((port) => port.target);
  if (mcpPorts.length !== 1 || mcpPorts[0] !== 8001) {
    failures.push(`ppid-mcp-server: aggregate development must expose container port 8001, found: ${mcpPorts.join(", ")}`);
  }
}

if (!development && config.services?.["ppid-api"]) {
  const apiPorts = (config.services["ppid-api"]?.ports ?? []).map((port) => port.published);
  if (apiPorts.length > 0) {
    failures.push(`ppid-api: production must not publish host ports, found: ${apiPorts.join(", ")}`);
  }
}

if (!development && config.services?.["ppid-mcp-server"]) {
  const mcpPorts = (config.services["ppid-mcp-server"]?.ports ?? []).map((port) => port.published);
  if (mcpPorts.length > 0) {
    failures.push(`ppid-mcp-server: production must not publish host ports, found: ${mcpPorts.join(", ")}`);
  }
}

if (config.services?.["skill-evaluator"]) {
  const evaluator = config.services["skill-evaluator"];
  if (evaluator.cap_add && evaluator.cap_add.length > 0) {
    failures.push("skill-evaluator: must not add capabilities");
  }
  if (evaluator.ports && evaluator.ports.length > 0) {
    failures.push("skill-evaluator: must not publish host ports");
  }
  if (!evaluator.read_only) {
    failures.push("skill-evaluator: must be read_only");
  }
}

for (const key of ["evaluator", "office-converter", "mineru", "vllm-reranker"]) {
  if (Object.keys(config.services ?? {}).includes(key)) {
    failures.push(`${key}: removed service must not be defined`);
  }
}

if (development && config.services?.["platform-web"]) {
  const platformWeb = config.services["platform-web"];
  const environment = platformWeb.environment ?? {};
  const nextCacheVolume = (platformWeb.volumes ?? []).find(
    (volume) => volume.target === "/usr/src/app/systems/platform/web/.next",
  );

  if (aggregate) {
    if (platformWeb.network_mode === "host") {
      failures.push("platform-web: aggregate development must not use host networking");
    }
    if (environment.PLATFORM_MCP_AGGREGATE_DEV !== "true") {
      failures.push("platform-web: aggregate development must set PLATFORM_MCP_AGGREGATE_DEV=true");
    }
  } else {
    if (platformWeb.network_mode !== "host") {
      failures.push("platform-web: standalone development must use host networking for the loopback-only Ollama tunnel");
    }
    if ((platformWeb.ports ?? []).length !== 0) {
      failures.push("platform-web: standalone development host networking must not publish duplicate ports");
    }
    if (environment.OLLAMA_BASE_URL !== "http://127.0.0.1:11434") {
      failures.push("platform-web: standalone development must use the loopback Ollama tunnel");
    }
  }

  if (nextCacheVolume?.type !== "volume") {
    failures.push("platform-web: development must isolate the container .next cache from the host bind mount");
  }

  if (!platformWeb.user) {
    failures.push("platform-web: development must run as the host development user so bind-mounted source stays writable");
  }

  const platformCommand = Array.isArray(platformWeb.command)
    ? platformWeb.command.join(" ")
    : String(platformWeb.command ?? "");
  if (!platformCommand.includes("npm run dev") || platformCommand.includes("npm ci") || platformCommand.includes("npm install")) {
    failures.push("platform-web: development must run the prebuilt dependency tree without mutating image files");
  }

  const devInit = config.services?.["platform-web-dev-init"];
  if (!devInit) {
    failures.push("platform-web: development must define a dependency-volume ownership init service");
  } else if (platformWeb.depends_on?.["platform-web-dev-init"]?.condition !== "service_completed_successfully") {
    failures.push("platform-web: development must wait for dependency-volume ownership init");
  }
}

if (development && aggregate && config.services?.["platform-scraping-worker"]) {
  const workerEnv = config.services["platform-scraping-worker"].environment ?? {};
  if (workerEnv.NODE_ENV !== "development") {
    failures.push("platform-scraping-worker: aggregate development must set NODE_ENV=development");
  }
  if (workerEnv.FIRECRAWL_BASE_URL !== "http://ai-plane-tunnel:3002") {
    failures.push(
      `platform-scraping-worker: aggregate development FIRECRAWL_BASE_URL must be http://ai-plane-tunnel:3002, found: ${
        workerEnv.FIRECRAWL_BASE_URL ?? "<missing>"
      }`,
    );
  }
  if (!("GOV_AGENT_ATTACHMENT_KEY" in workerEnv)) {
    failures.push("platform-scraping-worker: development must receive GOV_AGENT_ATTACHMENT_KEY");
  }
  if (!config.services["platform-scraping-worker"].user) {
    failures.push("platform-scraping-worker: development must run as the host development user");
  }
}

if (development && config.services?.["platform-attachment-worker"] && !config.services["platform-attachment-worker"].user) {
  failures.push("platform-attachment-worker: development must run as the host development user");
}

if (config.name === "platform" && config.services?.["platform-mcp-runtime"]) {
  failures.push("platform: must not define an MCP server");
}
if (config.name === "ppid") {
  for (const service of ["ppid-web", "ppid-api", "ppid-mcp-server"]) {
    if (!config.services?.[service]) failures.push(`ppid: missing ${service}`);
  }
}

if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
