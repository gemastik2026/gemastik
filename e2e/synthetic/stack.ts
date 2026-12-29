import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { repoRoot } from "./config.ts";

export interface LocalStackOptions {
  runId: string;
  mockAiUrl: string;
}

export interface LocalStack {
  projectName: string;
  env: Record<string, string>;
  cleanup: () => void;
  imageDigests: Record<string, string>;
}

interface DockerResult {
  status: number;
  stdout: string;
  stderr: string;
}

const IMAGE_SERVICES: ReadonlyArray<{ service: string; envName: string; defaultImage: string }> = [
  {
    service: "platform-api",
    envName: "E2E_IMAGE_PLATFORM_API",
    defaultImage: "gemastik-platform-api:latest",
  },
  {
    service: "platform-knowledge-worker",
    envName: "E2E_IMAGE_PLATFORM_KNOWLEDGE_WORKER",
    defaultImage: "gemastik-platform-api:latest",
  },
  {
    service: "platform-attachment-worker",
    envName: "E2E_IMAGE_PLATFORM_ATTACHMENT_WORKER",
    defaultImage: "gemastik-platform-api:latest",
  },
  {
    service: "platform-scraping-worker",
    envName: "E2E_IMAGE_PLATFORM_SCRAPING_WORKER",
    defaultImage: "gemastik-platform-api:latest",
  },
  {
    service: "platform-web",
    envName: "E2E_IMAGE_PLATFORM_WEB",
    defaultImage: "gemastik-platform-web:latest",
  },
  { service: "ppid-api", envName: "E2E_IMAGE_PPID_API", defaultImage: "gemastik-ppid-api:latest" },
  { service: "ppid-web", envName: "E2E_IMAGE_PPID_WEB", defaultImage: "gemastik-ppid-web:latest" },
  {
    service: "ppid-mcp-server",
    envName: "E2E_IMAGE_PPID_MCP_SERVER",
    defaultImage: "gemastik-ppid-mcp-server:latest",
  },
  {
    service: "dukcapil-api",
    envName: "E2E_IMAGE_DUKCAPIL_API",
    defaultImage: "gemastik-dukcapil-api:latest",
  },
  {
    service: "dukcapil-mcp-server",
    envName: "E2E_IMAGE_DUKCAPIL_MCP_SERVER",
    defaultImage: "gemastik-dukcapil-mcp-server:latest",
  },
  {
    service: "dpmptsp-api",
    envName: "E2E_IMAGE_DPMPTSP_API",
    defaultImage: "gemastik-dpmptsp-api:latest",
  },
  {
    service: "dpmptsp-mcp-server",
    envName: "E2E_IMAGE_DPMPTSP_MCP_SERVER",
    defaultImage: "gemastik-dpmptsp-mcp-server:latest",
  },
];

function docker(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  allowFailure = false,
): DockerResult {
  const result = spawnSync("docker", args, {
    cwd: repoRoot(),
    encoding: "utf8",
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const status = result.status ?? 1;
  if (status !== 0 && !allowFailure) {
    const output = `${result.stdout}\n${result.stderr}`.trim();
    throw new Error(
      `docker ${args.slice(0, 6).join(" ")} gagal (${String(status)}): ${output.slice(-3000)}`,
    );
  }
  return { status, stdout: result.stdout, stderr: result.stderr };
}

function reservePorts(count: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const servers: net.Server[] = [];
    const ports: number[] = [];
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      for (const server of servers) server.close();
      reject(error);
    };
    const bindNext = () => {
      if (servers.length === count) {
        settled = true;
        for (const server of servers) server.close();
        resolve(ports);
        return;
      }
      const server = net.createServer();
      server.once("error", fail);
      server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          fail(new Error("Tidak dapat memesan port loopback"));
          return;
        }
        ports.push(address.port);
        servers.push(server);
        bindNext();
      });
    };
    bindNext();
  });
}

function hex(length: number): string {
  return randomBytes(Math.ceil(length / 2))
    .toString("hex")
    .slice(0, length);
}

function base64Key(): string {
  return randomBytes(32).toString("base64");
}

function writeEnvFile(file: string, values: Record<string, string>): void {
  const content = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  writeFileSync(file, `${content}\n`, "utf8");
}

function writeOverride(
  file: string,
  input: {
    images: Record<string, string>;
    network: string;
    volumes: Record<string, string>;
    ports: Record<string, number>;
  },
): string {
  const lines: string[] = ["services:"];
  for (const [service, image] of Object.entries(input.images)) {
    lines.push(`  ${service}:`);
    lines.push(`    image: "${image}"`);
    if (service === "platform-api" || service.endsWith("-worker")) {
      lines.push("    environment:");
      lines.push("      NODE_ENV: development");
      lines.push('      PLATFORM_MCP_AGGREGATE_DEV: "true"');
    }
    if (service === "platform-api") {
      lines.push("    healthcheck: !override");
      lines.push(
        '      test: ["CMD", "node", "-e", "fetch(\'http://127.0.0.1:4000/api/health\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]',
      );
      lines.push("      interval: 2s");
      lines.push("      timeout: 3s");
      lines.push("      retries: 120");
    }
    if (service.endsWith("-worker")) {
      lines.push("    healthcheck: !override");
      lines.push('      test: ["CMD-SHELL", "exit 0"]');
      lines.push("      interval: 5s");
      lines.push("      timeout: 2s");
      lines.push("      retries: 3");
    }
    const port = input.ports[service];
    if (port !== undefined) {
      lines.push("    ports: !override");
      lines.push(`      - "127.0.0.1:${String(port)}:${String(portTarget(service))}"`);
    }
  }
  for (const [service, port] of Object.entries(input.ports)) {
    if (Object.hasOwn(input.images, service)) continue;
    lines.push(`  ${service}:`);
    lines.push("    ports: !override");
    lines.push(`      - "127.0.0.1:${String(port)}:${String(portTarget(service))}"`);
  }
  lines.push("networks:");
  lines.push("  default:");
  lines.push(`    name: ${input.network}`);
  lines.push("volumes:");
  for (const [key, name] of Object.entries(input.volumes)) {
    lines.push(`  ${key}:`);
    lines.push(`    name: ${name}`);
  }
  lines.push("");
  const content = lines.join("\n");
  writeFileSync(file, content, "utf8");
  return content;
}

function portTarget(service: string): number {
  switch (service) {
    case "platform-api":
      return 4000;
    case "platform-web":
      return 3000;
    case "platform-db":
      return 5432;
    case "platform-seaweedfs-s3":
      return 8333;
    case "ppid-api":
      return 8000;
    case "ppid-web":
      return 8080;
    case "ppid-mcp-server":
      return 8001;
    case "dukcapil-api":
      return 8000;
    case "dukcapil-mcp-server":
      return 8101;
    case "dpmptsp-api":
      return 8000;
    case "dpmptsp-mcp-server":
      return 8201;
    default:
      throw new Error(`Port target tidak dikenal untuk layanan ${service}`);
  }
}

function composeArgs(envFile: string, overrideFile: string, projectName: string): string[] {
  return [
    "compose",
    "-p",
    projectName,
    "--env-file",
    envFile,
    "-f",
    path.join(repoRoot(), "compose.yml"),
    "-f",
    overrideFile,
  ];
}

export async function startLocalStack(options: LocalStackOptions): Promise<LocalStack> {
  const root = repoRoot();
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "gemastik-e2e-synthetic-"));
  const envFile = path.join(tempDir, "synthetic.env");
  const overrideFile = path.join(tempDir, "compose.override.yml");
  const stateFile = path.join(tempDir, "state.json");
  const reportDir = path.join(root, "test-results", "e2e-synthetic", options.runId);
  const projectName = `e2e-synthetic-${options.runId}`;
  const network = `${projectName}-net`;
  const volumePrefix = `${projectName}-vol`;

  const [
    dbPort,
    s3Port,
    apiPort,
    webPort,
    ppidApiPort,
    ppidWebPort,
    ppidMcpPort,
    dukcapilApiPort,
    dukcapilMcpPort,
    dpmptspApiPort,
    dpmptspMcpPort,
  ] = await reservePorts(11);
  if (
    dbPort === undefined ||
    s3Port === undefined ||
    apiPort === undefined ||
    webPort === undefined ||
    ppidApiPort === undefined ||
    ppidWebPort === undefined ||
    ppidMcpPort === undefined ||
    dukcapilApiPort === undefined ||
    dukcapilMcpPort === undefined ||
    dpmptspApiPort === undefined ||
    dpmptspMcpPort === undefined
  ) {
    throw new Error("Gagal memesan seluruh port loopback");
  }

  const images: Record<string, string> = {};
  const missingImages: string[] = [];
  for (const entry of IMAGE_SERVICES) {
    const image = process.env[entry.envName]?.trim() || entry.defaultImage;
    images[entry.service] = image;
    const inspected = docker(["image", "inspect", image], process.env, true);
    if (inspected.status !== 0) missingImages.push(`${entry.service}=${image}`);
  }
  if (missingImages.length > 0) {
    if (process.env["E2E_SYNTHETIC_BUILD"] !== "1") {
      throw new Error(
        `Image lokal belum tersedia: ${missingImages.join(", ")}. Jalankan dengan E2E_SYNTHETIC_BUILD=1 atau sediakan image melalui variabel E2E_IMAGE_*.`,
      );
    }
    process.stdout.write(
      `Membangun image lokal yang belum tersedia: ${missingImages.join(", ")}\n`,
    );
    docker(["compose", "-f", "compose.yml", "--env-file", ".env.example", "build"], process.env);
  }

  const platformAdminPassword = `Adm-${hex(18)}!`;
  const ppidAdminPassword = `Ppid-${hex(18)}!`;
  const dukcapilAdminPassword = `Duk-${hex(18)}!`;
  const dpmptspAdminPassword = `Dpm-${hex(18)}!`;
  const institutionAdminPassword = `Inst-${hex(18)}!`;
  const ppidIntegrationToken = hex(64);
  const ppidMcpToken = hex(64);
  const dukcapilIntegrationToken = hex(64);
  const dukcapilMcpToken = hex(64);
  const dpmptspIntegrationToken = hex(64);
  const dpmptspMcpToken = hex(64);
  const lightragServiceToken = hex(64);
  const lightragSigningSecret = base64Key();
  const lightragWorkspaceSecret = base64Key();
  const postgresUser = `e2e_${options.runId}`;
  const postgresPassword = hex(32);
  const postgresDb = `e2e_${options.runId}`;
  const storageAccessKey = `e2e${hex(8)}`;
  const storageSecretKey = hex(32);
  const platformAdminEmail = `admin-${options.runId}@example.test`;
  const ppidAdminUsername = `ppid-admin-${options.runId}`;
  const dukcapilAdminUsername = `dukcapil-admin-${options.runId}`;
  const dpmptspAdminUsername = `dpmptsp-admin-${options.runId}`;
  const institutionAdminEmail = `instansi-admin-${options.runId}@example.test`;
  const ppidWebUrl = `http://127.0.0.1:${String(ppidWebPort)}`;
  const platformWebUrl = `http://127.0.0.1:${String(webPort)}`;
  const platformApiUrl = `http://127.0.0.1:${String(apiPort)}`;
  const ppidApiUrl = `http://127.0.0.1:${String(ppidApiPort)}`;
  const dukcapilApiUrl = `http://127.0.0.1:${String(dukcapilApiPort)}`;
  const dpmptspApiUrl = `http://127.0.0.1:${String(dpmptspApiPort)}`;

  const env: Record<string, string> = {
    NODE_ENV: "development",
    ENVIRONMENT: "test",
    PLATFORM_MCP_AGGREGATE_DEV: "true",
    GOV_AGENT_MCP_APPS_ENABLED: "true",
    GOV_AGENT_FORM_ENABLED: "true",
    GOV_AGENT_FORM_AI_ENABLED: "false",
    APP_URL: platformWebUrl,
    POSTGRES_USER: postgresUser,
    POSTGRES_PASSWORD: postgresPassword,
    POSTGRES_DB: postgresDb,
    STORAGE_ACCESS_KEY: storageAccessKey,
    STORAGE_SECRET_KEY: storageSecretKey,
    STORAGE_PUBLIC_ENDPOINT: `http://127.0.0.1:${String(s3Port)}`,
    STORAGE_REGION: "us-east-1",
    STORAGE_URL_TTL_SECONDS: "300",
    GOV_AGENT_ATTACHMENT_KEY: base64Key(),
    GOV_AGENT_COOKIE_HASH_KEY: base64Key(),
    MCP_CREDENTIAL_KEY_BASE64: base64Key(),
    OLLAMA_BASE_URL: `http://host.docker.internal:${new URL(options.mockAiUrl).port}`,
    OLLAMA_MODEL: "synthetic-model",
    OLLAMA_EMBEDDING_MODEL: "synthetic-embedding",
    OLLAMA_CONTEXT_LENGTH: "32768",
    LIGHTRAG_ADAPTER_URL: `http://host.docker.internal:${new URL(options.mockAiUrl).port}`,
    LIGHTRAG_SERVICE_TOKEN: lightragServiceToken,
    LIGHTRAG_SIGNING_SECRET: lightragSigningSecret,
    LIGHTRAG_WORKSPACE_SECRET: lightragWorkspaceSecret,
    LIGHTRAG_QUERY_TIMEOUT_MS: "30000",
    KNOWLEDGE_DEADLINE_MS: "45000",
    KNOWLEDGE_SYNTHESIS_RESERVE_MS: "10000",
    KNOWLEDGE_GENERATION_POLL_MS: "200",
    FIRECRAWL_BASE_URL: `http://host.docker.internal:${new URL(options.mockAiUrl).port}`,
    SCREENSHOT_FALLBACK_BASE_URL: "",
    INTERNAL_API_TOKEN: hex(48),
    BOOTSTRAP_ADMIN_EMAIL: platformAdminEmail,
    BOOTSTRAP_ADMIN_PASSWORD: platformAdminPassword,
    BOOTSTRAP_ADMIN_NAME: `Admin Sintetis ${options.runId}`,
    BOOTSTRAP_INSTITUTION_NAME: "PPID",
    BOOTSTRAP_INSTITUTION_SLUG: "ppid",
    BOOTSTRAP_AGENT_NAME: "Gov-Agent Sintetis",
    WORKER_POLL_INTERVAL_MS: "250",
    WORKER_LEASE_SECONDS: "30",
    PPID_POSTGRES_USER: "ppid",
    PPID_POSTGRES_PASSWORD: hex(32),
    PPID_POSTGRES_DB: "ppid",
    SECRET_KEY: hex(64),
    ACCESS_TOKEN_EXPIRE_MINUTES: "30",
    CORS_ORIGINS: `${ppidWebUrl},http://localhost:${String(ppidWebPort)},${ppidApiUrl}`,
    COOKIE_SECURE: "false",
    COOKIE_SAMESITE: "lax",
    FIRST_ADMIN_USERNAME: ppidAdminUsername,
    FIRST_ADMIN_PASSWORD: ppidAdminPassword,
    PPID_INTEGRATION_TOKEN: ppidIntegrationToken,
    PPID_INTEGRATION_RATE_PER_MINUTE: "1000",
    PPID_INTEGRATION_BURST: "1000",
    PPID_MCP_ACCESS_TOKEN: ppidMcpToken,
    PPID_MCP_ALLOWED_ORIGINS: "",
    PPID_MCP_RATE_LIMIT_PER_MINUTE: "1000",
    DUKCAPIL_INTEGRATION_TOKEN: dukcapilIntegrationToken,
    DUKCAPIL_MCP_ACCESS_TOKEN: dukcapilMcpToken,
    DUKCAPIL_ADMIN_USERNAME: dukcapilAdminUsername,
    DUKCAPIL_ADMIN_PASSWORD: dukcapilAdminPassword,
    DUKCAPIL_SESSION_SECRET: hex(64),
    DUKCAPIL_COOKIE_SECURE: "false",
    DUKCAPIL_COOKIE_SAMESITE: "lax",
    DUKCAPIL_ADMIN_ORIGINS: `${dukcapilApiUrl},http://localhost:${String(dukcapilApiPort)}`,
    DUKCAPIL_LOGIN_RATE_LIMIT_PER_MINUTE: "100",
    DUKCAPIL_MCP_RATE_LIMIT_PER_MINUTE: "1000",
    DUKCAPIL_MCP_ALLOWED_ORIGINS: "",
    DPMPTSP_INTEGRATION_TOKEN: dpmptspIntegrationToken,
    DPMPTSP_MCP_ACCESS_TOKEN: dpmptspMcpToken,
    DPMPTSP_ADMIN_USERNAME: dpmptspAdminUsername,
    DPMPTSP_ADMIN_PASSWORD: dpmptspAdminPassword,
    DPMPTSP_SESSION_SECRET: hex(64),
    DPMPTSP_COOKIE_SECURE: "false",
    DPMPTSP_COOKIE_SAMESITE: "lax",
    DPMPTSP_ADMIN_ORIGINS: `${dpmptspApiUrl},http://localhost:${String(dpmptspApiPort)}`,
    DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE: "100",
    DPMPTSP_MCP_RATE_LIMIT_PER_MINUTE: "1000",
    DPMPTSP_MCP_ALLOWED_ORIGINS: "",
    PLATFORM_POSTGRES_VOLUME: `${volumePrefix}-platform-postgres`,
    PLATFORM_SEAWEEDFS_VOLUME: `${volumePrefix}-platform-seaweedfs`,
  };

  const volumes: Record<string, string> = {
    platform_postgres_data: `${volumePrefix}-platform-postgres`,
    platform_seaweedfs_data: `${volumePrefix}-platform-seaweedfs`,
    ppid_postgres_data: `${volumePrefix}-ppid-postgres`,
    ppid_uploads: `${volumePrefix}-ppid-uploads`,
    dukcapil_data: `${volumePrefix}-dukcapil`,
    dpmptsp_data: `${volumePrefix}-dpmptsp`,
  };
  const ports: Record<string, number> = {
    "platform-db": dbPort,
    "platform-seaweedfs-s3": s3Port,
    "platform-api": apiPort,
    "platform-web": webPort,
    "ppid-api": ppidApiPort,
    "ppid-web": ppidWebPort,
    "ppid-mcp-server": ppidMcpPort,
    "dukcapil-api": dukcapilApiPort,
    "dukcapil-mcp-server": dukcapilMcpPort,
    "dpmptsp-api": dpmptspApiPort,
    "dpmptsp-mcp-server": dpmptspMcpPort,
  };
  writeEnvFile(envFile, env);
  writeOverride(overrideFile, { images, network, volumes, ports });
  const compose = composeArgs(envFile, overrideFile, projectName);
  const fullEnv: NodeJS.ProcessEnv = { ...process.env, ...env };

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    try {
      docker([...compose, "down", "-v", "--remove-orphans", "--timeout", "20"], fullEnv, true);
      const residualContainers = docker(
        ["ps", "-aq", "--filter", `label=com.docker.compose.project=${projectName}`],
        fullEnv,
        true,
      ).stdout.trim();
      const residualVolumes = docker(
        ["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${projectName}`],
        fullEnv,
        true,
      ).stdout.trim();
      const residualNetworks = docker(
        ["network", "ls", "-q", "--filter", `label=com.docker.compose.project=${projectName}`],
        fullEnv,
        true,
      ).stdout.trim();
      if (residualContainers) {
        docker(["rm", "-f", ...residualContainers.split(/\s+/)], fullEnv, true);
      }
      if (residualVolumes) {
        docker(["volume", "rm", "-f", ...residualVolumes.split(/\s+/)], fullEnv, true);
      }
      if (residualNetworks) {
        docker(["network", "rm", ...residualNetworks.split(/\s+/)], fullEnv, true);
      }
      const remainingContainers = docker(
        ["ps", "-aq", "--filter", `label=com.docker.compose.project=${projectName}`],
        fullEnv,
        true,
      ).stdout.trim();
      const remainingVolumes = docker(
        ["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${projectName}`],
        fullEnv,
        true,
      ).stdout.trim();
      const remainingNetworks = docker(
        ["network", "ls", "-q", "--filter", `label=com.docker.compose.project=${projectName}`],
        fullEnv,
        true,
      ).stdout.trim();
      if (remainingContainers || remainingVolumes || remainingNetworks) {
        throw new Error(
          `Residu stack sintetis tersisa: containers=${remainingContainers || "-"} volumes=${remainingVolumes || "-"} networks=${remainingNetworks || "-"}`,
        );
      }
    } finally {
      if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
    }
  };

  try {
    const config = docker([...compose, "config", "--quiet"], fullEnv, true);
    if (config.status !== 0) {
      throw new Error(`Konfigurasi Compose sintetis tidak valid: ${config.stderr.slice(-2000)}`);
    }
    process.stdout.write(`Menjalankan stack sintetis terisolasi ${projectName}...\n`);
    const up = docker(
      [...compose, "up", "-d", "--no-build", "--wait", "--wait-timeout", "240"],
      fullEnv,
      true,
    );
    if (up.status !== 0) {
      process.stderr.write(`${up.stderr.slice(-4000)}\n`);
      const logs = docker(
        [...compose, "logs", "--no-color", "--tail", "80", "platform-web", "ppid-mcp-server"],
        fullEnv,
        true,
      );
      if (logs.stdout) process.stderr.write(`${logs.stdout}\n`);
      if (logs.stderr) process.stderr.write(`${logs.stderr}\n`);
      const ps = docker([...compose, "ps", "-a"], fullEnv, true);
      if (ps.stdout) process.stderr.write(`${ps.stdout}\n`);
      throw new Error("Compose gagal dijalankan");
    }
  } catch (error) {
    cleanup();
    throw error;
  }

  const imageDigests: Record<string, string> = {};
  for (const [service, image] of Object.entries(images)) {
    const inspected = docker(["image", "inspect", "--format", "{{.Id}}", image], process.env, true);
    imageDigests[service] = inspected.status === 0 ? inspected.stdout.trim() : image;
  }

  const harnessEnv: Record<string, string> = {
    ...env,
    E2E_SYNTHETIC_RUN_ID: options.runId,
    E2E_PLATFORM_WEB_URL: platformWebUrl,
    E2E_PLATFORM_API_URL: platformApiUrl,
    E2E_PPID_WEB_URL: ppidWebUrl,
    E2E_PPID_API_URL: ppidApiUrl,
    E2E_PPID_MCP_URL: `http://127.0.0.1:${String(ppidMcpPort)}`,
    E2E_DUKCAPIL_API_URL: dukcapilApiUrl,
    E2E_DUKCAPIL_MCP_URL: `http://127.0.0.1:${String(dukcapilMcpPort)}`,
    E2E_DPMPTSP_API_URL: dpmptspApiUrl,
    E2E_DPMPTSP_MCP_URL: `http://127.0.0.1:${String(dpmptspMcpPort)}`,
    E2E_MOCK_AI_URL: options.mockAiUrl,
    E2E_CONTROLLED_PAGE_URL: `http://controlled.synthetic.test/berita-${options.runId}`,
    E2E_STATE_FILE: stateFile,
    E2E_REPORT_DIR: reportDir,
    E2E_DB_HOST: "127.0.0.1",
    E2E_DB_PORT: String(dbPort),
    E2E_DB_USER: postgresUser,
    E2E_DB_PASSWORD: postgresPassword,
    E2E_DB_NAME: postgresDb,
    E2E_PLATFORM_ADMIN_EMAIL: platformAdminEmail,
    E2E_PLATFORM_ADMIN_PASSWORD: platformAdminPassword,
    E2E_PLATFORM_ADMIN_NAME: `Admin Sintetis ${options.runId}`,
    E2E_PPID_ADMIN_USERNAME: ppidAdminUsername,
    E2E_PPID_ADMIN_PASSWORD: ppidAdminPassword,
    E2E_PPID_INTEGRATION_TOKEN: ppidIntegrationToken,
    E2E_PPID_MCP_TOKEN: ppidMcpToken,
    E2E_DUKCAPIL_ADMIN_USERNAME: dukcapilAdminUsername,
    E2E_DUKCAPIL_ADMIN_PASSWORD: dukcapilAdminPassword,
    E2E_DUKCAPIL_INTEGRATION_TOKEN: dukcapilIntegrationToken,
    E2E_DUKCAPIL_MCP_TOKEN: dukcapilMcpToken,
    E2E_DPMPTSP_ADMIN_USERNAME: dpmptspAdminUsername,
    E2E_DPMPTSP_ADMIN_PASSWORD: dpmptspAdminPassword,
    E2E_DPMPTSP_INTEGRATION_TOKEN: dpmptspIntegrationToken,
    E2E_DPMPTSP_MCP_TOKEN: dpmptspMcpToken,
    E2E_INSTITUTION_ADMIN_EMAIL: institutionAdminEmail,
    E2E_INSTITUTION_ADMIN_PASSWORD: institutionAdminPassword,
    E2E_INSTITUTION_ADMIN_NAME: `Admin Instansi Sintetis ${options.runId}`,
  };

  return { projectName, env: harnessEnv, cleanup, imageDigests };
}
