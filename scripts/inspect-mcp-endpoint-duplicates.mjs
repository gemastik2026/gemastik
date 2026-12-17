/**
 * Read-only report of MCP connections that share a canonical endpoint.
 *
 * The report never selects credentials, health metadata, conversation
 * contents, or other resident data. It flags the exact Dukcapil/Antrean pair
 * that migration 0025 may consolidate and fails the process when any duplicate
 * group is ambiguous, unknown, or has an empty canonical identity.
 */
import pg from "pg";
import { PLATFORM_DB } from "./lib/acceptance-env.mjs";
import { canonicalMcpEndpoint } from "./lib/mcp-endpoint-identity.mjs";

const args = new Set(process.argv.slice(2));
const jsonOnly = args.has("--json");

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();
let report;
let exitCode = 0;
try {
  await db.query("begin transaction read only");
  const rows = (
    await db.query(
      `select c.id, c.name, c.owner_scope::text as owner_scope, c.institution_id,
              i.slug::text as institution_slug, c.endpoint, c.status::text as status,
              c.discovery_revision, c.published_revision
         from public.mcp_connections c
         left join public.institutions i on i.id = c.institution_id
        order by c.name, c.id`,
    )
  ).rows;
  await db.query("rollback");

  const groups = new Map();
  const emptyIdentity = [];
  for (const row of rows) {
    const identity = canonicalMcpEndpoint(row.endpoint);
    const publicRow = {
      id: row.id,
      name: row.name,
      ownerScope: row.owner_scope,
      institutionId: row.institution_id,
      institutionSlug: row.institution_slug,
      status: row.status,
      discoveryRevision: row.discovery_revision,
      publishedRevision: row.published_revision,
    };
    if (!identity) {
      emptyIdentity.push(publicRow);
      continue;
    }
    const group = groups.get(identity) ?? [];
    group.push(publicRow);
    groups.set(identity, group);
  }

  const duplicateGroups = [];
  for (const [endpointIdentity, connections] of groups) {
    if (connections.length < 2) continue;
    const names = connections.map((entry) => entry.name.trim().toLowerCase()).sort();
    const owners = new Set(connections.map((entry) => entry.institutionId));
    const sameDukcapilOwner =
      connections.every(
        (entry) => entry.ownerScope === "institution" && entry.institutionSlug === "dukcapil",
      ) &&
      owners.size === 1 &&
      owners.has(connections[0].institutionId);
    const exactPair =
      connections.length === 2 &&
      sameDukcapilOwner &&
      names[0] === "antrean" &&
      names[1] === "dukcapil";
    const target = exactPair
      ? connections.find((entry) => entry.name.trim().toLowerCase() === "dukcapil")
      : null;
    const source = exactPair
      ? connections.find((entry) => entry.name.trim().toLowerCase() === "antrean")
      : null;
    duplicateGroups.push({
      endpointIdentity,
      classification: exactPair ? "dukcapil_antrean_pair" : "ambiguous_or_unknown",
      targetConnectionId: target?.id ?? null,
      sourceConnectionId: source?.id ?? null,
      connections,
    });
  }

  const eligiblePairs = duplicateGroups.filter(
    (group) => group.classification === "dukcapil_antrean_pair",
  );
  const invalidGroups = duplicateGroups.filter(
    (group) => group.classification !== "dukcapil_antrean_pair",
  );
  const blocked = emptyIdentity.length > 0 || invalidGroups.length > 0 || eligiblePairs.length > 1;
  if (blocked) exitCode = 2;

  report = {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    connectionCount: rows.length,
    duplicateGroupCount: duplicateGroups.length,
    eligiblePairCount: eligiblePairs.length,
    blocked,
    emptyIdentity,
    duplicateGroups,
    action: blocked
      ? "MIGRATION_BLOCKED"
      : eligiblePairs.length === 1
        ? "MIGRATE_PAIR_AND_INSTALL_UNIQUE_RULE"
        : "NO_DUPLICATES_INSTALL_UNIQUE_RULE",
  };
} finally {
  await db.end();
}

if (jsonOnly) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    `Read-only duplicate endpoint report: connections=${report.connectionCount} duplicateGroups=${report.duplicateGroupCount} eligiblePairs=${report.eligiblePairCount} blocked=${report.blocked}`,
  );
  for (const group of report.duplicateGroups) {
    console.log(
      `- ${group.classification}: ${group.connections
        .map((entry) => `${entry.id}:${entry.institutionSlug ?? "platform"}:${entry.name}`)
        .join(", ")} (${group.endpointIdentity})`,
    );
  }
  for (const entry of report.emptyIdentity) {
    console.log(
      `- empty identity: ${entry.id}:${entry.institutionSlug ?? "platform"}:${entry.name}`,
    );
  }
  console.log(`Action: ${report.action}`);
}
if (exitCode !== 0) process.exitCode = exitCode;
