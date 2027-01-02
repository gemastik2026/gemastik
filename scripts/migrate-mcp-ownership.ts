import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import pg from "pg";
import { z } from "zod";
import { PLATFORM_DB, ROOT_URL } from "./lib/acceptance-env.ts";
import { resolveEvidencePath, sanitizeEvidence } from "./lib/evidence.ts";
import { canonicalMcpEndpoint } from "./lib/mcp-endpoint-identity.ts";

function arg(name: string, fallback: string): string;
function arg(name: string): string | null;
function arg(name: string, fallback: string | null = null): string | null {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

function messageOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message: unknown = error.message;
    if (typeof message === "string") return message;
    if (
      typeof message === "number" ||
      typeof message === "boolean" ||
      typeof message === "bigint" ||
      typeof message === "symbol"
    ) {
      return String(message);
    }
    if (message === null || message === undefined) return "";
    if (typeof message === "function") return message.toString();
    return JSON.stringify(message);
  }
  return "";
}

const mappingPath = arg("--mapping");
if (!mappingPath) throw new Error("--mapping <file> is required");
const apply = process.argv.includes("--apply");
const outArg = arg("--out");
const outputPath = outArg === null ? null : resolveEvidencePath(ROOT_URL, outArg, "--out");
const mappingSchema = z
  .array(
    z
      .object({
        connectionId: z.string(),
        expectedName: z.string().nullish(),
        expectedEndpoint: z.string().nullish(),
        institutionSlug: z.string(),
        publish: z.unknown().optional(),
      })
      .loose(),
  )
  .min(1, "mapping must be a non-empty array");
const parsedMapping: unknown = JSON.parse(readFileSync(mappingPath, "utf8"));
const mapping = mappingSchema.parse(parsedMapping);

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: string;
};

type ConnectionRow = {
  id: string;
  name: string;
  endpoint: string;
  owner_scope: string;
  institution_id: string | null;
  discovery_revision: unknown;
  published_revision: unknown;
  status: string;
  tool_count: number;
  skill_count: number;
};

type IdRow = {
  id: string;
};

interface SourceInfo {
  id: string;
  name: string;
  endpoint: string;
  ownerScope: string;
  institutionId: string | null;
}

interface TargetInfo {
  id: string;
  slug: string;
  name: string;
}

interface Decision {
  connectionId: string;
  expectedName: string | null | undefined;
  expectedEndpoint: string | null | undefined;
  targetSlug: string;
  publish: boolean;
  status: string;
  source: SourceInfo | null;
  target: TargetInfo | null;
  dependencies: {
    tools: number;
    skills: number;
    discoveryRevision: unknown;
    publishedRevision: unknown;
    health: string;
  } | null;
}

interface Conflict {
  connectionId: string;
  reason: string;
  conflictingConnectionId?: string | undefined;
}

interface Report {
  generatedAt: string;
  applied: boolean;
  decisions: Decision[];
  conflicts: Conflict[];
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
});
await db.connect();

const institutions = (
  await db.query<InstitutionRow>(
    `select id, slug::text as slug, name, status::text as status from public.institutions`,
  )
).rows;
const bySlug = new Map(institutions.map((row) => [row.slug, row]));

const report: Report = {
  generatedAt: new Date().toISOString(),
  applied: apply,
  decisions: [],
  conflicts: [],
};

for (const entry of mapping) {
  const decision: Decision = {
    connectionId: entry.connectionId,
    expectedName: entry.expectedName,
    expectedEndpoint: entry.expectedEndpoint,
    targetSlug: entry.institutionSlug,
    publish: entry.publish === true,
    status: "pending",
    source: null,
    target: null,
    dependencies: null,
  };
  const institution = bySlug.get(entry.institutionSlug);
  if (!institution || institution.status !== "active") {
    decision.status = "conflict";
    report.conflicts.push({
      connectionId: entry.connectionId,
      reason: "target institution missing or inactive",
    });
    report.decisions.push(decision);
    continue;
  }
  decision.target = { id: institution.id, slug: institution.slug, name: institution.name };

  const rows = (
    await db.query<ConnectionRow>(
      `select id, name, endpoint, owner_scope::text as owner_scope, institution_id,
              discovery_revision, published_revision, status::text as status,
              (select count(*)::int from public.mcp_tools t where t.connection_id = c.id) as tool_count,
              (select count(*)::int from public.mcp_skills s where s.connection_id = c.id) as skill_count
         from public.mcp_connections c where id = $1`,
      [entry.connectionId],
    )
  ).rows;
  const connection = rows[0];
  if (!connection) {
    decision.status = "conflict";
    report.conflicts.push({ connectionId: entry.connectionId, reason: "connection not found" });
    report.decisions.push(decision);
    continue;
  }
  decision.source = {
    id: connection.id,
    name: connection.name,
    endpoint: connection.endpoint,
    ownerScope: connection.owner_scope,
    institutionId: connection.institution_id,
  };
  decision.dependencies = {
    tools: connection.tool_count,
    skills: connection.skill_count,
    discoveryRevision: connection.discovery_revision,
    publishedRevision: connection.published_revision,
    health: connection.status,
  };
  if (entry.expectedName && connection.name !== entry.expectedName) {
    decision.status = "conflict";
    report.conflicts.push({
      connectionId: entry.connectionId,
      reason: `name mismatch: expected ${entry.expectedName}, found ${connection.name}`,
    });
    report.decisions.push(decision);
    continue;
  }
  if (
    entry.expectedEndpoint &&
    canonicalMcpEndpoint(connection.endpoint) !== canonicalMcpEndpoint(entry.expectedEndpoint)
  ) {
    decision.status = "conflict";
    report.conflicts.push({
      connectionId: entry.connectionId,
      reason: `endpoint mismatch: expected ${entry.expectedEndpoint}, found ${connection.endpoint}`,
    });
    report.decisions.push(decision);
    continue;
  }
  if (connection.institution_id === institution.id) {
    decision.status = "already-owned";
    report.decisions.push(decision);
    continue;
  }

  const nameConflict = (
    await db.query<IdRow>(
      `select id from public.mcp_connections
        where owner_scope = 'institution' and institution_id = $1
          and lower(name) = lower($2) and id <> $3
        limit 1`,
      [institution.id, connection.name, connection.id],
    )
  ).rows[0];
  if (nameConflict) {
    decision.status = "conflict";
    report.conflicts.push({
      connectionId: entry.connectionId,
      reason: `target owner already has a connection named ${connection.name}`,
      conflictingConnectionId: nameConflict.id,
    });
    report.decisions.push(decision);
    continue;
  }
  const endpointConflict = (
    await db.query<IdRow>(
      `select id from public.mcp_connections
        where owner_scope = 'institution' and institution_id = $1
          and endpoint_identity = private.canonical_mcp_endpoint($2) and id <> $3
        limit 1`,
      [institution.id, connection.endpoint, connection.id],
    )
  ).rows[0];
  if (endpointConflict) {
    decision.status = "conflict";
    report.conflicts.push({
      connectionId: entry.connectionId,
      reason: "target owner already registered this endpoint",
      conflictingConnectionId: endpointConflict.id,
    });
    report.decisions.push(decision);
    continue;
  }

  decision.status = apply ? "applied" : "ready";
  report.decisions.push(decision);

  if (!apply) continue;

  const client = new pg.Client({
    connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${String(PLATFORM_DB.port)}/${PLATFORM_DB.database}`,
  });
  await client.connect();
  try {
    await client.query("begin");
    await client.query("lock table public.mcp_connections in exclusive mode");
    await client.query(
      "alter table public.mcp_connections disable trigger mcp_connections_owner_immutable",
    );
    const publish = entry.publish === true;
    await client.query(
      `update public.mcp_connections
          set owner_scope = 'institution',
              institution_id = $2,
              published_revision = case when $3::boolean then discovery_revision else null end,
              published_at = case when $3::boolean then coalesce(published_at, now()) else null end,
              published_by = case when $3::boolean then coalesce(published_by, created_by) else null end,
              updated_at = now()
        where id = $1`,
      [entry.connectionId, institution.id, publish],
    );
    await client.query(
      "alter table public.mcp_connections enable trigger mcp_connections_owner_immutable",
    );
    await client.query(
      `update public.mcp_tools t
          set qualified_name = $2 || '/' || t.connection_id::text || '/' || t.name
         from public.mcp_connections c
        where c.id = t.connection_id and c.id = $1`,
      [entry.connectionId, institution.slug],
    );
    await client.query(`select public.rebuild_mcp_skill_tool_permissions($1::uuid)`, [
      entry.connectionId,
    ]);
    await client.query(
      `insert into public.audit_events
         (institution_id, actor_id, action, object_type, object_id, result, metadata)
       select $2, c.created_by, 'mcp.connection_owner_migrated', 'mcp_connection', c.id::text,
              'success',
              jsonb_build_object(
                'owner_scope', 'institution',
                'portal', 'migration',
                'crossOwner', true,
                'object', 'mcp_connection',
                'sourceOwnerScope', $3::text,
                'sourceInstitutionId', $4::uuid,
                'publishedRevision', c.published_revision
              )
         from public.mcp_connections c where c.id = $1`,
      [entry.connectionId, institution.id, connection.owner_scope, connection.institution_id],
    );

    await client.query("savepoint verify_immutable_owner");
    let enforced = false;
    try {
      await client.query(
        `update public.mcp_connections set institution_id = gen_random_uuid() where id = $1`,
        [entry.connectionId],
      );
    } catch (error) {
      enforced = messageOf(error).includes("RESOURCE_OWNER_IMMUTABLE");
      await client.query("rollback to savepoint verify_immutable_owner");
    }
    if (!enforced)
      throw new Error(`owner-immutable trigger is not enforced for ${entry.connectionId}`);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    decision.status = "failed";
    report.conflicts.push({
      connectionId: entry.connectionId,
      reason: error instanceof Error ? error.message : String(error),
    });
  } finally {
    await client.end().catch(() => undefined);
  }
}

await db.end();
const sanitized = sanitizeEvidence(`${JSON.stringify(report, null, 2)}\n`);
if (typeof sanitized !== "string") throw new Error("sanitized migration report must be text");
if (outputPath !== null) {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, sanitized);
}
console.log(sanitized.trimEnd());
if (outputPath !== null) console.log(`MIGRATION REPORT -> ${outputPath}`);
if (report.conflicts.length > 0) process.exitCode = 1;
