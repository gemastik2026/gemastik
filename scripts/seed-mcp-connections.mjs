/**
 * Register and discover the three institution MCP connections in the isolated
 * test stack. Uses only the public Platform API as a Platform Admin.
 */
import { API_BASE, env } from "./lib/acceptance-env.mjs";

const ADMIN_EMAIL = env.BOOTSTRAP_ADMIN_EMAIL || "admin@govagent.local";
const ADMIN_PASSWORD = env.BOOTSTRAP_ADMIN_PASSWORD || "govagent-admin-2026";

let cookie = "";

async function request(path, init = {}) {
  const headers = { Origin: env.APP_URL || "http://localhost:3000", ...(init.headers ?? {}) };
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie?.() ?? []) {
    const [pair] = entry.split(";");
    const [name, ...rest] = pair.split("=");
    if (name === "gov-agent-session" || name.includes("session")) {
      cookie = `${name}=${rest.join("=")}`;
    }
  }
  return response;
}

async function login() {
  const response = await request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!response.ok) throw new Error(`login ${response.status} ${await response.text()}`);
  console.log(`logged in as ${ADMIN_EMAIL}`);
}

const connections = [
  {
    name: "PPID",
    endpoint: env.PPID_ADAPTER_ENDPOINT || "http://ppid-mcp-server:8001/mcp",
    bearerToken: env.PPID_ADAPTER_BEARER_TOKEN || env.PPID_MCP_ACCESS_TOKEN,
  },
  {
    name: "Dukcapil",
    endpoint: env.DUKCAPIL_ADAPTER_ENDPOINT || "http://dukcapil-mcp-server:8101/mcp",
    bearerToken: env.DUKCAPIL_ADAPTER_BEARER_TOKEN || env.DUKCAPIL_MCP_ACCESS_TOKEN,
  },
  {
    name: "DPMPTSP",
    endpoint: env.DPMPTSP_ADAPTER_ENDPOINT || "http://dpmptsp-mcp-server:8201/mcp",
    bearerToken: env.DPMPTSP_ADAPTER_BEARER_TOKEN || env.DPMPTSP_MCP_ACCESS_TOKEN,
  },
];

async function list() {
  const response = await request("/platform/mcp/collection?limit=100");
  if (!response.ok) throw new Error(`list ${response.status} ${await response.text()}`);
  const body = await response.json();
  return Array.isArray(body) ? body : (body.items ?? body.connections ?? []);
}

async function ensure(connection) {
  const existing = await list();
  const found = existing.find((entry) => entry.name === connection.name);
  if (found) return found;
  const response = await request("/platform/mcp/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: connection.name,
      endpoint: connection.endpoint,
      authType: connection.bearerToken ? "bearer_token" : "none",
      ...(connection.bearerToken ? { bearerToken: connection.bearerToken } : {}),
    }),
  });
  if (!response.ok)
    throw new Error(`create ${connection.name} ${response.status} ${await response.text()}`);
  const body = await response.json();
  return body.connection ?? body;
}

async function discover(connection) {
  const response = await request(`/platform/mcp/connections/${connection.id}/discover`, {
    method: "POST",
  });
  if (!response.ok)
    throw new Error(`discover ${connection.name} ${response.status} ${await response.text()}`);
  const body = await response.json();
  const tools = body.tools ?? body.result?.tools ?? [];
  console.log(
    `${connection.name}: ${connection.endpoint} discovered ${tools.length} tools` +
      ` revision=${body.protocolRevision ?? body.protocol_revision ?? "?"}`,
  );
}

await login();
for (const connection of connections) {
  const stored = await ensure(connection);
  await discover(stored);
}
