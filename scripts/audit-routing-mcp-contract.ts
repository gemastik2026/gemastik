import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, ROOT_URL, env } from "./lib/acceptance-env.ts";
import { stringifyJson } from "./lib/json.ts";
import { resolveEvidencePath, sanitizeEvidence } from "./lib/evidence.ts";

const APPLY = process.argv.includes("--apply");
function outOption(argv: readonly string[]): string | null {
  let value: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) continue;
    if (argument === "--out") {
      value = argv[++index] ?? null;
      if (!value) throw new Error("--out membutuhkan path");
    } else if (argument.startsWith("--out=")) {
      value = argument.slice("--out=".length);
      if (!value) throw new Error("--out membutuhkan path");
    }
  }
  return value;
}
const outputValue = outOption(process.argv.slice(2));
const output = outputValue === null ? null : resolveEvidencePath(ROOT_URL, outputValue, "--out");
if (output !== null) mkdirSync(dirname(output), { recursive: true });

const TOKEN_BY_PORT: Record<string, string | undefined> = {
  "8001": env["PPID_MCP_ACCESS_TOKEN"],
  "8101": env["DUKCAPIL_MCP_ACCESS_TOKEN"],
  "8201": env["DPMPTSP_MCP_ACCESS_TOKEN"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hostEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return `http://127.0.0.1:${port}/mcp`;
}

interface ToolInfo {
  name: string;
  operationClass: unknown;
  operationRole: unknown;
  validationTool: unknown;
  reconcileTool: unknown;
  hasReview: boolean;
  hasDocumentPolicy: boolean;
}

async function listTools(endpoint: string): Promise<ToolInfo[]> {
  const url = new URL(endpoint);
  const token = TOKEN_BY_PORT[url.port];
  const transport = new StreamableHTTPClientTransport(new URL(hostEndpoint(endpoint)), {
    ...(token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {}),
  });
  const client = new Client(
    { name: "routing-contract-audit", version: "0.1.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools;
    return tools.map((tool) => {
      const metaValue: unknown = tool._meta;
      const meta: Record<string, unknown> = isRecord(metaValue) ? metaValue : {};
      return {
        name: tool.name,
        operationClass: meta["gov.gemastik/operationClass"] ?? null,
        operationRole: meta["gov.gemastik/operationRole"] ?? null,
        validationTool: meta["gov.gemastik/validationTool"] ?? null,
        reconcileTool: meta["gov.gemastik/reconcileTool"] ?? null,
        hasReview: meta["gov.gemastik/review"] !== undefined,
        hasDocumentPolicy: meta["gov.gemastik/documentPolicy"] !== undefined,
      };
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}

let cookie = "";
async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) headers.set("Origin", APP_ORIGIN);
  if (cookie && !headers.has("Cookie")) headers.set("Cookie", cookie);
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie()) {
    const pair = entry.split(";")[0];
    if (
      pair !== undefined &&
      (pair.toLowerCase().includes("session") || pair.includes("gov-agent"))
    ) {
      cookie = pair;
    }
  }
  return response;
}

async function login(): Promise<void> {
  const response = await api("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: stringifyJson({
      email: env["BOOTSTRAP_ADMIN_EMAIL"] || "admin@govagent.local",
      password: env["BOOTSTRAP_ADMIN_PASSWORD"] || "govagent-admin-2026",
    }),
  });
  if (!response.ok) throw new Error(`login ${String(response.status)}`);
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

type ConnectionRow = {
  id: string;
  name: string;
  endpoint: string;
  discovery_revision: unknown;
  published_revision: unknown;
};
const connections = (
  await db.query<ConnectionRow>(
    `select id, name, endpoint, discovery_revision, published_revision
       from public.mcp_connections
      where endpoint ilike '%mcp-server%'
      order by name, id`,
  )
).rows;

interface AuditSuccess {
  connectionId: string;
  name: string;
  endpoint: string;
  discoveryRevision: unknown;
  publishedRevision: unknown;
  toolCount: number;
  missingClass: number;
  unknownClass: number;
  missingRole: number;
  classes: Record<string, number>;
  tools: ToolInfo[];
}

interface AuditFailure {
  connectionId: string;
  name: string;
  endpoint: string;
  error: string;
}

const audits: Array<AuditSuccess | AuditFailure> = [];
for (const connection of connections) {
  try {
    const tools = await listTools(connection.endpoint);
    const classes: Record<string, number> = {};
    for (const value of new Set(tools.map((tool) => tool.operationClass))) {
      classes[String(value)] = tools.filter((tool) => tool.operationClass === value).length;
    }
    const summary: AuditSuccess = {
      connectionId: connection.id,
      name: connection.name,
      endpoint: connection.endpoint,
      discoveryRevision: connection.discovery_revision,
      publishedRevision: connection.published_revision,
      toolCount: tools.length,
      missingClass: tools.filter((tool) => !tool.operationClass).length,
      unknownClass: tools.filter((tool) => tool.operationClass === "unknown").length,
      missingRole: tools.filter((tool) => !tool.operationRole).length,
      classes,
      tools,
    };
    audits.push(summary);
    console.log(
      `${connection.name}: ${String(tools.length)} tools, missingClass=${String(summary.missingClass)}, unknownClass=${String(summary.unknownClass)}, missingRole=${String(summary.missingRole)}`,
    );
  } catch (error) {
    audits.push({
      connectionId: connection.id,
      name: connection.name,
      endpoint: connection.endpoint,
      error: error instanceof Error ? error.message : String(error),
    });
    console.log(`${connection.name}: AUDIT FAILED ${String(error)}`);
  }
}

const applied: Array<Record<string, unknown>> = [];
if (APPLY) {
  await login();
  for (const connection of connections) {
    const discovered = await api(`/platform/mcp/connections/${connection.id}/discover`, {
      method: "POST",
    });
    if (!discovered.ok) {
      const body = await discovered.text();
      applied.push({
        connectionId: connection.id,
        name: connection.name,
        discoverError: `${String(discovered.status)} ${body}`,
      });
      console.log(`${connection.name}: discover failed ${String(discovered.status)}`);
      continue;
    }
    const parsedBody: unknown = await discovered.json();
    if (!isRecord(parsedBody)) throw new Error("Invalid discover response");
    const revision = parsedBody["revision"];
    const published = await api(`/platform/mcp/connections/${connection.id}/publication`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: stringifyJson({ published: true, expectedDiscoveryRevision: revision }),
    });
    if (!published.ok) {
      applied.push({
        connectionId: connection.id,
        name: connection.name,
        revision,
        publishError: `${String(published.status)} ${await published.text()}`,
      });
      console.log(`${connection.name}: publish failed ${String(published.status)}`);
      continue;
    }
    applied.push({ connectionId: connection.id, name: connection.name, revision, published: true });
    console.log(`${connection.name}: rediscovered and published revision ${String(revision)}`);
  }
}

type StoredRow = {
  name: string;
  operation_class: string;
  tools: number;
  metadata_matches: number;
  roles_present: number;
};
const stored = await db.query<StoredRow>(`
  select c.name, t.operation_class,
         count(*)::int as tools,
         count(*) filter (where t.capability_metadata->>'gov.gemastik/operationClass' = t.operation_class)::int as metadata_matches,
         count(*) filter (where t.capability_metadata->>'gov.gemastik/operationRole' is not null)::int as roles_present
    from public.mcp_tools t
    join public.mcp_connections c on c.id = t.connection_id
   where t.is_active and not t.admin_disabled
     and t.discovery_revision = c.published_revision
   group by c.name, t.operation_class
   order by c.name, t.operation_class
`);
const storedSummary = stored.rows;
const payload = {
  auditedAt: new Date().toISOString(),
  model: env["OLLAMA_MODEL"],
  apply: APPLY,
  raw: audits,
  stored: storedSummary,
  applied,
};
const sanitizedText = sanitizeEvidence(`${stringifyJson(payload, null, 2)}\n`);
if (typeof sanitizedText !== "string") throw new Error("sanitized audit must be text");
const text = sanitizedText;
if (output !== null) writeFileSync(output, text);
console.log(text.trimEnd());
if (output !== null) console.log(`AUDIT -> ${output}`);
await db.end();
