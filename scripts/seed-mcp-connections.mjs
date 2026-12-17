/**
 * Register and discover institution-owned MCP connections.
 *
 * Ownership is resolved by slug through the platform institutions API and sent
 * explicitly on create. Connections are matched by owner + canonical endpoint,
 * never by display name alone, and the full collection is paginated. Re-running
 * with identical configuration does not create a revision.
 *
 * Publication is opt-in (`--publish` or MCP_SEED_PUBLISH=true) so a routine
 * seed never republishes a connection an admin deliberately withdrew.
 */
import { API_BASE, env } from "./lib/acceptance-env.mjs";
import { canonicalMcpEndpoint } from "./lib/mcp-endpoint-identity.mjs";

const ADMIN_EMAIL = env.BOOTSTRAP_ADMIN_EMAIL || "admin@govagent.local";
const ADMIN_PASSWORD = env.BOOTSTRAP_ADMIN_PASSWORD || "govagent-admin-2026";
const PUBLISH = process.argv.includes("--publish") || env.MCP_SEED_PUBLISH === "true";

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

async function institutions() {
  const response = await request("/platform/institutions");
  if (!response.ok) throw new Error(`institutions ${response.status} ${await response.text()}`);
  const body = await response.json();
  return Array.isArray(body) ? body : (body.institutions ?? []);
}

function resolveInstitution(all, slug) {
  const matches = all.filter((entry) => entry.slug === slug);
  if (matches.length !== 1) {
    throw new Error(
      `institution slug ${slug} resolved to ${matches.length} rows; stop instead of guessing`,
    );
  }
  const [institution] = matches;
  if (institution.status !== "active") {
    throw new Error(`institution ${slug} is ${institution.status}; refusing to register MCP`);
  }
  return institution;
}

async function listOwned(institutionId) {
  const items = [];
  for (let page = 1; page <= 100; page += 1) {
    const params = new URLSearchParams({
      mode: "numbered",
      page: String(page),
      pageSize: "100",
      owner: institutionId,
    });
    const response = await request(`/platform/mcp/collection?${params}`);
    if (!response.ok) throw new Error(`list ${response.status} ${await response.text()}`);
    const body = await response.json();
    const batch = body.items ?? [];
    items.push(...batch);
    if (!body.totalPages || page >= body.totalPages || batch.length === 0) break;
  }
  return items;
}

async function create(connection, institution) {
  const response = await request("/platform/mcp/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: connection.name,
      endpoint: connection.endpoint,
      authType: connection.bearerToken ? "bearer_token" : "none",
      ownerScope: "institution",
      institutionId: institution.id,
      ...(connection.bearerToken ? { bearerToken: connection.bearerToken } : {}),
    }),
  });
  if (!response.ok)
    throw new Error(`create ${connection.name} ${response.status} ${await response.text()}`);
  return response.json();
}

async function discover(connectionId, name) {
  const response = await request(`/platform/mcp/connections/${connectionId}/discover`, {
    method: "POST",
  });
  if (!response.ok) throw new Error(`discover ${name} ${response.status} ${await response.text()}`);
  return response.json();
}

async function publish(connection, revision) {
  const response = await request(`/platform/mcp/connections/${connection.id}/publication`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ published: true, expectedDiscoveryRevision: revision }),
  });
  if (!response.ok)
    throw new Error(`publish ${connection.name} ${response.status} ${await response.text()}`);
  return response.json();
}

const connections = [
  {
    institutionSlug: env.PPID_INSTITUTION_SLUG || "ppid",
    name: "PPID",
    endpoint: env.PPID_ADAPTER_ENDPOINT || "http://ppid-mcp-server:8001/mcp",
    bearerToken: env.PPID_ADAPTER_BEARER_TOKEN || env.PPID_MCP_ACCESS_TOKEN,
  },
  {
    institutionSlug: env.DUKCAPIL_INSTITUTION_SLUG || "dukcapil",
    name: "Dukcapil",
    endpoint: env.DUKCAPIL_ADAPTER_ENDPOINT || "http://dukcapil-mcp-server:8101/mcp",
    bearerToken: env.DUKCAPIL_ADAPTER_BEARER_TOKEN || env.DUKCAPIL_MCP_ACCESS_TOKEN,
  },
  {
    institutionSlug: env.DPMPTSP_INSTITUTION_SLUG || "dpmptsp",
    name: "DPMPTSP",
    endpoint: env.DPMPTSP_ADAPTER_ENDPOINT || "http://dpmptsp-mcp-server:8201/mcp",
    bearerToken: env.DPMPTSP_ADAPTER_BEARER_TOKEN || env.DPMPTSP_MCP_ACCESS_TOKEN,
  },
];

const summary = [];
await login();
const allInstitutions = await institutions();

for (const connection of connections) {
  const institution = resolveInstitution(allInstitutions, connection.institutionSlug);
  const owned = await listOwned(institution.id);
  const identity = canonicalMcpEndpoint(connection.endpoint);
  const byNameMatches = owned.filter(
    (entry) => entry.name.trim().toLowerCase() === connection.name.trim().toLowerCase(),
  );
  const endpointMatches = owned.filter(
    (entry) => canonicalMcpEndpoint(entry.endpoint) === identity,
  );
  if (byNameMatches.length > 1) {
    throw new Error(
      `name ${connection.name} matched ${byNameMatches.length} connections for ${connection.institutionSlug}; refuse ambiguous seed`,
    );
  }
  if (endpointMatches.length > 1) {
    throw new Error(
      `endpoint ${identity} matched ${endpointMatches.length} connections for ${connection.institutionSlug}; refuse ambiguous seed`,
    );
  }
  const byName = byNameMatches[0] ?? null;
  if (byName && canonicalMcpEndpoint(byName.endpoint) !== identity) {
    throw new Error(
      `name ${connection.name} already exists for ${connection.institutionSlug} on a different endpoint; refuse to overwrite`,
    );
  }

  let stored = byName ?? endpointMatches[0] ?? null;
  let changed = false;
  if (!stored) {
    const created = await create(connection, institution);
    stored = created.connection ?? created;
    changed = true;
  } else {
    if (stored.owner?.institutionId !== institution.id) {
      throw new Error(
        `connection ${stored.id} owner ${stored.owner?.institutionId} does not match ${institution.id}`,
      );
    }
    if (canonicalMcpEndpoint(stored.endpoint) !== identity) {
      throw new Error(`connection ${stored.id} endpoint changed while seeding`);
    }
  }

  const revisionBefore = Number(stored.discoveryRevision ?? 0);
  if (changed || revisionBefore <= 0) {
    const discovered = await discover(stored.id, connection.name);
    const tools = discovered.tools ?? [];
    console.log(
      `${connection.institutionSlug}/${connection.name}: discovered ${tools.length} tools revision=${discovered.revision}${stored.name && stored.name !== connection.name ? ` (reused ${stored.id} named ${stored.name})` : ""}`,
    );
    stored.discoveryRevision = discovered.revision;
  } else {
    console.log(
      `${connection.institutionSlug}/${connection.name}: configuration identical, discovery skipped (revision ${revisionBefore})${stored.name !== connection.name ? ` (reused ${stored.id} named ${stored.name})` : ""}`,
    );
  }

  if (PUBLISH) {
    const result = await publish(stored, stored.discoveryRevision);
    stored = result.connection;
    console.log(
      `${connection.institutionSlug}/${connection.name}: published revision ${stored.publication?.publishedRevision}`,
    );
  }

  summary.push({
    institutionSlug: connection.institutionSlug,
    institutionId: institution.id,
    name: connection.name,
    storedName: stored.name,
    id: stored.id,
    endpointIdentity: identity,
    discoveryRevision: stored.discoveryRevision,
    publishedRevision: stored.publication?.publishedRevision ?? null,
    changed,
  });
}

console.log(JSON.stringify({ publish: PUBLISH, connections: summary }, null, 2));
