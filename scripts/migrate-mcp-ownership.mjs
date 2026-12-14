/**
 * One-time ownership move for MCP connections.
 *
 * Input is an explicit verified mapping of connection ID -> institution slug.
 * The script never infers ownership from a display name or endpoint.
 *
 *   node scripts/migrate-mcp-ownership.mjs --mapping mapping.json [--apply]
 *
 * Dry-run is the default. `--apply` runs one transaction that locks the table,
 * temporarily disables only the immutable-owner trigger, moves the rows,
 * restores and verifies the trigger before commit, rewrites owner-dependent
 * qualified names, rebuilds grants, and records an audit event.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import pg from "pg";
import { PLATFORM_DB } from "./lib/acceptance-env.mjs";
import { canonicalMcpEndpoint } from "./lib/mcp-endpoint-identity.mjs";

function arg(name, fallback = null) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const mappingPath = arg("--mapping");
if (!mappingPath) throw new Error("--mapping <file> is required");
const apply = process.argv.includes("--apply");
const outputPath = arg(
  "--out",
  "docs/evidence/mcp-ownership-2026-12-14/ownership-migration-report.json",
);
const mapping = JSON.parse(readFileSync(mappingPath, "utf8"));
if (!Array.isArray(mapping) || mapping.length === 0)
  throw new Error("mapping must be a non-empty array");

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

const institutions = (
  await db.query(
    `select id, slug::text as slug, name, status::text as status from public.institutions`,
  )
).rows;
const bySlug = new Map(institutions.map((row) => [row.slug, row]));

const report = {
  generatedAt: new Date().toISOString(),
  applied: apply,
  decisions: [],
  conflicts: [],
};

for (const entry of mapping) {
  const decision = {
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
    await db.query(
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
    await db.query(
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
    await db.query(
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
    connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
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
    // Prove the trigger is enforced again before the transaction commits.
    await client.query("savepoint verify_immutable_owner");
    let enforced = false;
    try {
      await client.query(
        `update public.mcp_connections set institution_id = gen_random_uuid() where id = $1`,
        [entry.connectionId],
      );
    } catch (error) {
      enforced = String(error?.message ?? "").includes("RESOURCE_OWNER_IMMUTABLE");
      await client.query("rollback to savepoint verify_immutable_owner");
    }
    if (!enforced)
      throw new Error(`owner-immutable trigger is not enforced for ${entry.connectionId}`);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    decision.status = "failed";
    report.conflicts.push({ connectionId: entry.connectionId, reason: error.message });
  } finally {
    await client.end().catch(() => undefined);
  }
}

await db.end();
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (report.conflicts.length > 0) process.exitCode = 1;
