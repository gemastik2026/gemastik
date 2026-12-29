import path from "node:path";
import process from "node:process";

export interface HarnessConfig {
  runId: string;
  platformWebUrl: string;
  platformApiUrl: string;
  ppidWebUrl: string;
  ppidApiUrl: string;
  ppidMcpUrl: string;
  dukcapilApiUrl: string;
  dukcapilMcpUrl: string;
  dpmptspApiUrl: string;
  dpmptspMcpUrl: string;
  mockAiUrl: string;
  controlledPageUrl: string;
  stateFile: string;
  reportDir: string;
  database: {
    host: string;
    port: number;
    user: string;
    password: string;
    name: string;
  };
  platformAdmin: { email: string; password: string; name: string };
  ppidAdmin: { username: string; password: string };
  ppidIntegrationToken: string;
  ppidMcpToken: string;
  dukcapilAdmin: { username: string; password: string };
  dukcapilIntegrationToken: string;
  dukcapilMcpToken: string;
  dpmptspAdmin: { username: string; password: string };
  dpmptspIntegrationToken: string;
  dpmptspMcpToken: string;
  institutionAdmin: { email: string; password: string; displayName: string };
}

export interface HarnessState {
  institutions: Record<string, { id: string; slug: string; name: string }>;
  connections: Record<string, string>;
  ppidTicket?: string;
  ppidSourceId?: string;
  firecrawlSourceId?: string;
  controlledPageToken?: string;
  knowledgeToken?: string;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Environment wajib tidak tersedia: ${name}`);
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value : fallback;
}

function integer(name: string): number {
  const raw = required(name);
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`Nilai numerik tidak valid: ${name}`);
  return value;
}

export function loadConfig(): HarnessConfig {
  return {
    runId: required("E2E_SYNTHETIC_RUN_ID"),
    platformWebUrl: required("E2E_PLATFORM_WEB_URL").replace(/\/+$/, ""),
    platformApiUrl: required("E2E_PLATFORM_API_URL").replace(/\/+$/, ""),
    ppidWebUrl: required("E2E_PPID_WEB_URL").replace(/\/+$/, ""),
    ppidApiUrl: required("E2E_PPID_API_URL").replace(/\/+$/, ""),
    ppidMcpUrl: required("E2E_PPID_MCP_URL").replace(/\/+$/, ""),
    dukcapilApiUrl: required("E2E_DUKCAPIL_API_URL").replace(/\/+$/, ""),
    dukcapilMcpUrl: required("E2E_DUKCAPIL_MCP_URL").replace(/\/+$/, ""),
    dpmptspApiUrl: required("E2E_DPMPTSP_API_URL").replace(/\/+$/, ""),
    dpmptspMcpUrl: required("E2E_DPMPTSP_MCP_URL").replace(/\/+$/, ""),
    mockAiUrl: optional("E2E_MOCK_AI_URL", ""),
    controlledPageUrl: required("E2E_CONTROLLED_PAGE_URL"),
    stateFile: required("E2E_STATE_FILE"),
    reportDir: required("E2E_REPORT_DIR"),
    database: {
      host: optional("E2E_DB_HOST", "127.0.0.1"),
      port: integer("E2E_DB_PORT"),
      user: required("E2E_DB_USER"),
      password: required("E2E_DB_PASSWORD"),
      name: required("E2E_DB_NAME"),
    },
    platformAdmin: {
      email: required("E2E_PLATFORM_ADMIN_EMAIL"),
      password: required("E2E_PLATFORM_ADMIN_PASSWORD"),
      name: optional("E2E_PLATFORM_ADMIN_NAME", "Admin Sintetis"),
    },
    ppidAdmin: {
      username: required("E2E_PPID_ADMIN_USERNAME"),
      password: required("E2E_PPID_ADMIN_PASSWORD"),
    },
    ppidIntegrationToken: required("E2E_PPID_INTEGRATION_TOKEN"),
    ppidMcpToken: required("E2E_PPID_MCP_TOKEN"),
    dukcapilAdmin: {
      username: required("E2E_DUKCAPIL_ADMIN_USERNAME"),
      password: required("E2E_DUKCAPIL_ADMIN_PASSWORD"),
    },
    dukcapilIntegrationToken: required("E2E_DUKCAPIL_INTEGRATION_TOKEN"),
    dukcapilMcpToken: required("E2E_DUKCAPIL_MCP_TOKEN"),
    dpmptspAdmin: {
      username: required("E2E_DPMPTSP_ADMIN_USERNAME"),
      password: required("E2E_DPMPTSP_ADMIN_PASSWORD"),
    },
    dpmptspIntegrationToken: required("E2E_DPMPTSP_INTEGRATION_TOKEN"),
    dpmptspMcpToken: required("E2E_DPMPTSP_MCP_TOKEN"),
    institutionAdmin: {
      email: required("E2E_INSTITUTION_ADMIN_EMAIL"),
      password: required("E2E_INSTITUTION_ADMIN_PASSWORD"),
      displayName: optional("E2E_INSTITUTION_ADMIN_NAME", "Admin Instansi Sintetis"),
    },
  };
}

export function repoRoot(): string {
  return path.resolve(import.meta.dirname, "..", "..");
}
