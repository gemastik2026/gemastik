import { API_BASE, env } from "./lib/acceptance-env.ts";
import { canonicalMcpEndpoint } from "./lib/mcp-endpoint-identity.ts";
import { z } from "zod";

const ADMIN_EMAIL = env["BOOTSTRAP_ADMIN_EMAIL"] || "admin@govagent.local";
const ADMIN_PASSWORD = env["BOOTSTRAP_ADMIN_PASSWORD"] || "govagent-admin-2026";
const PUBLISH = process.argv.includes("--publish") || env["MCP_SEED_PUBLISH"] === "true";

let cookie = "";

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) {
    headers.set("Origin", env["APP_URL"] || "http://localhost:3000");
  }
  if (cookie) headers.set("Cookie", cookie);
  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  for (const entry of response.headers.getSetCookie()) {
    const pair = entry.split(";")[0];
    if (pair === undefined) continue;
    const [name, ...rest] = pair.split("=");
    if (name === undefined) continue;
    if (name === "gov-agent-session" || name.includes("session")) {
      cookie = `${name}=${rest.join("=")}`;
    }
  }
  return response;
}

const revisionSchema = z.union([z.string(), z.number(), z.null()]);
const connectionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    endpoint: z.string(),
    owner: z
      .object({
        institutionId: z.string().nullish(),
      })
      .loose()
      .optional(),
    discoveryRevision: revisionSchema.optional(),
    publication: z
      .object({
        publishedRevision: revisionSchema.optional(),
      })
      .loose()
      .optional(),
  })
  .loose();
const institutionSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    status: z.string(),
  })
  .loose();
const institutionsResponseSchema = z.union([
  z.array(institutionSchema),
  z.object({ institutions: z.array(institutionSchema).optional() }).loose(),
]);
const listResponseSchema = z
  .object({
    items: z.array(connectionSchema).optional(),
    totalPages: z.number().nullable().optional(),
  })
  .loose();
const discoverSchema = z
  .object({
    revision: revisionSchema,
    tools: z.array(z.unknown()).optional(),
  })
  .loose();
const publishResponseSchema = z.object({ connection: connectionSchema }).loose();

type Connection = z.infer<typeof connectionSchema>;
type Institution = z.infer<typeof institutionSchema>;

interface SeedConnection {
  institutionSlug: string;
  name: string;
  endpoint: string;
  bearerToken?: string | undefined;
}

async function login(): Promise<void> {
  const response = await request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!response.ok) throw new Error(`login ${String(response.status)} ${await response.text()}`);
  console.log(`logged in as ${ADMIN_EMAIL}`);
}

async function institutions(): Promise<Institution[]> {
  const response = await request("/platform/institutions");
  if (!response.ok)
    throw new Error(`institutions ${String(response.status)} ${await response.text()}`);
  const parsed: unknown = await response.json();
  const body = institutionsResponseSchema.parse(parsed);
  return Array.isArray(body) ? body : (body.institutions ?? []);
}

function resolveInstitution(all: readonly Institution[], slug: string): Institution {
  const matches = all.filter((entry) => entry.slug === slug);
  if (matches.length !== 1) {
    throw new Error(
      `institution slug ${slug} resolved to ${String(matches.length)} rows; stop instead of guessing`,
    );
  }
  const institution = matches[0];
  if (!institution) throw new Error(`institution slug ${slug} missing`);
  if (institution.status !== "active") {
    throw new Error(`institution ${slug} is ${institution.status}; refusing to register MCP`);
  }
  return institution;
}

async function listOwned(institutionId: string): Promise<Connection[]> {
  const items: Connection[] = [];
  for (let page = 1; page <= 100; page += 1) {
    const params = new URLSearchParams({
      mode: "numbered",
      page: String(page),
      pageSize: "100",
      owner: institutionId,
    });
    const response = await request(`/platform/mcp/collection?${params.toString()}`);
    if (!response.ok) throw new Error(`list ${String(response.status)} ${await response.text()}`);
    const parsed: unknown = await response.json();
    const body = listResponseSchema.parse(parsed);
    const batch = body.items ?? [];
    items.push(...batch);
    if (!body.totalPages || page >= body.totalPages || batch.length === 0) break;
  }
  return items;
}

async function create(connection: SeedConnection, institution: Institution): Promise<Connection> {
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
    throw new Error(
      `create ${connection.name} ${String(response.status)} ${await response.text()}`,
    );
  const parsed: unknown = await response.json();
  const wrapped = z.object({ connection: connectionSchema }).loose().safeParse(parsed);
  if (wrapped.success) return wrapped.data.connection;
  return connectionSchema.parse(parsed);
}

async function discover(
  connectionId: string,
  name: string,
): Promise<z.infer<typeof discoverSchema>> {
  const response = await request(`/platform/mcp/connections/${connectionId}/discover`, {
    method: "POST",
  });
  if (!response.ok)
    throw new Error(`discover ${name} ${String(response.status)} ${await response.text()}`);
  const parsed: unknown = await response.json();
  return discoverSchema.parse(parsed);
}

async function publish(connection: Connection, revision: unknown): Promise<Connection> {
  const response = await request(`/platform/mcp/connections/${connection.id}/publication`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ published: true, expectedDiscoveryRevision: revision }),
  });
  if (!response.ok)
    throw new Error(
      `publish ${connection.name} ${String(response.status)} ${await response.text()}`,
    );
  const parsed: unknown = await response.json();
  return publishResponseSchema.parse(parsed).connection;
}

const connections: SeedConnection[] = [
  {
    institutionSlug: env["PPID_INSTITUTION_SLUG"] || "ppid",
    name: "PPID",
    endpoint: env["PPID_ADAPTER_ENDPOINT"] || "http://ppid-mcp-server:8001/mcp",
    bearerToken: env["PPID_ADAPTER_BEARER_TOKEN"] || env["PPID_MCP_ACCESS_TOKEN"],
  },
  {
    institutionSlug: env["DUKCAPIL_INSTITUTION_SLUG"] || "dukcapil",
    name: "Dukcapil",
    endpoint: env["DUKCAPIL_ADAPTER_ENDPOINT"] || "http://dukcapil-mcp-server:8101/mcp",
    bearerToken: env["DUKCAPIL_ADAPTER_BEARER_TOKEN"] || env["DUKCAPIL_MCP_ACCESS_TOKEN"],
  },
  {
    institutionSlug: env["DPMPTSP_INSTITUTION_SLUG"] || "dpmptsp",
    name: "DPMPTSP",
    endpoint: env["DPMPTSP_ADAPTER_ENDPOINT"] || "http://dpmptsp-mcp-server:8201/mcp",
    bearerToken: env["DPMPTSP_ADAPTER_BEARER_TOKEN"] || env["DPMPTSP_MCP_ACCESS_TOKEN"],
  },
];

const summary: Array<Record<string, unknown>> = [];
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
      `name ${connection.name} matched ${String(byNameMatches.length)} connections for ${connection.institutionSlug}; refuse ambiguous seed`,
    );
  }
  if (endpointMatches.length > 1) {
    throw new Error(
      `endpoint ${String(identity)} matched ${String(endpointMatches.length)} connections for ${connection.institutionSlug}; refuse ambiguous seed`,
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
    stored = created;
    changed = true;
  } else {
    if (stored.owner?.institutionId !== institution.id) {
      throw new Error(
        `connection ${stored.id} owner ${String(stored.owner?.institutionId)} does not match ${institution.id}`,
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
      `${connection.institutionSlug}/${connection.name}: discovered ${String(tools.length)} tools revision=${String(discovered.revision)}${stored.name && stored.name !== connection.name ? ` (reused ${stored.id} named ${stored.name})` : ""}`,
    );
    stored.discoveryRevision = discovered.revision;
  } else {
    console.log(
      `${connection.institutionSlug}/${connection.name}: configuration identical, discovery skipped (revision ${String(revisionBefore)})${stored.name !== connection.name ? ` (reused ${stored.id} named ${stored.name})` : ""}`,
    );
  }

  if (PUBLISH) {
    const result = await publish(stored, stored.discoveryRevision);
    stored = result;
    console.log(
      `${connection.institutionSlug}/${connection.name}: published revision ${String(stored.publication?.publishedRevision)}`,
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
