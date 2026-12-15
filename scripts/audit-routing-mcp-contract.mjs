/**
 * Audit raw tools/list metadata for every institution MCP connection and,
 * with --apply, rediscover + republish the current revision so the stored
 * contract and public skill facts match the provider.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import pg from "pg";
import { API_BASE, APP_ORIGIN, PLATFORM_DB, ROOT_URL, env } from "./lib/acceptance-env.mjs";

const APPLY = process.argv.includes("--apply");
const outputArg = process.argv.find((value) => value.startsWith("--out="));
const output =
  outputArg?.slice("--out=".length) ??
  `${ROOT_URL}docs/evidence/routing-gov-agent/contract-audit-${new Date()
    .toISOString()
    .replace(/[:.]/g, "-")}/audit.json`;
mkdirSync(output.replace(/[\\/][^\\/]+$/, ""), { recursive: true });

const TOKEN_BY_PORT = {
  8001: env.PPID_MCP_ACCESS_TOKEN,
  8101: env.DUKCAPIL_MCP_ACCESS_TOKEN,
  8201: env.DPMPTSP_MCP_ACCESS_TOKEN,
};

function hostEndpoint(endpoint) {
  const url = new URL(endpoint);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return `http://127.0.0.1:${port}/mcp`;
}

async function listTools(endpoint) {
  const url = new URL(endpoint);
  const token = TOKEN_BY_PORT[url.port];
  const transport = new StreamableHTTPClientTransport(new URL(hostEndpoint(endpoint)), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  const client = new Client(
    { name: "routing-contract-audit", version: "0.1.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools;
    return tools.map((tool) => {
      const meta = tool._meta && typeof tool._meta === "object" ? tool._meta : {};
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
async function api(path, init = {}) {
  const headers = {
    Origin: APP_ORIGIN,
    ...(cookie ? { Cookie: cookie } : {}),
    ...(init.headers ?? {}),
  };
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie?.() ?? []) {
    const pair = entry.split(";")[0];
    if (pair.toLowerCase().includes("session") || pair.includes("gov-agent")) cookie = pair;
  }
  return response;
}

async function login() {
  const response = await api("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: env.BOOTSTRAP_ADMIN_EMAIL || "admin@govagent.local",
      password: env.BOOTSTRAP_ADMIN_PASSWORD || "govagent-admin-2026",
    }),
  });
  if (!response.ok) throw new Error(`login ${response.status}`);
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

const connections = (
  await db.query(
    `select id, name, endpoint, discovery_revision, published_revision
       from public.mcp_connections
      where endpoint ilike '%mcp-server%'
      order by name, id`,
  )
).rows;

const audits = [];
for (const connection of connections) {
  try {
    const tools = await listTools(connection.endpoint);
    const summary = {
      connectionId: connection.id,
      name: connection.name,
      endpoint: connection.endpoint,
      discoveryRevision: connection.discovery_revision,
      publishedRevision: connection.published_revision,
      toolCount: tools.length,
      missingClass: tools.filter((tool) => !tool.operationClass).length,
      unknownClass: tools.filter((tool) => tool.operationClass === "unknown").length,
      missingRole: tools.filter((tool) => !tool.operationRole).length,
      classes: Object.fromEntries(
        [...new Set(tools.map((tool) => tool.operationClass))].map((value) => [
          String(value),
          tools.filter((tool) => tool.operationClass === value).length,
        ]),
      ),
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

let applied = [];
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
        discoverError: `${discovered.status} ${body}`,
      });
      console.log(`${connection.name}: discover failed ${discovered.status}`);
      continue;
    }
    const body = await discovered.json();
    const revision = body.revision;
    const published = await api(`/platform/mcp/connections/${connection.id}/publication`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ published: true, expectedDiscoveryRevision: revision }),
    });
    if (!published.ok) {
      applied.push({
        connectionId: connection.id,
        name: connection.name,
        revision,
        publishError: `${published.status} ${await published.text()}`,
      });
      console.log(`${connection.name}: publish failed ${published.status}`);
      continue;
    }
    applied.push({ connectionId: connection.id, name: connection.name, revision, published: true });
    console.log(`${connection.name}: rediscovered and published revision ${String(revision)}`);
  }
}

const stored = await db.query(`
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
writeFileSync(
  output,
  `${JSON.stringify(
    {
      auditedAt: new Date().toISOString(),
      model: env.OLLAMA_MODEL,
      apply: APPLY,
      raw: audits,
      stored: storedSummary,
      applied,
    },
    null,
    2,
  )}\n`,
);
console.log(`AUDIT -> ${output}`);
await db.end();
