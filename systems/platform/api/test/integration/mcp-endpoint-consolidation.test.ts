import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import {
  McpEndpointConsolidation1700000000025,
  migrations,
} from "../../src/database/migrations/migrations";
import type { DataSource } from "typeorm";

const baseUrl = process.env["DATABASE_URL_TEST"];

const beforeConsolidation = migrations.filter(
  (migration) => migration !== McpEndpointConsolidation1700000000025,
);

function databaseUrl(name: string): string {
  if (!baseUrl) throw new Error("DATABASE_URL_TEST is required");
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function createTempDatabase(): Promise<{ name: string; url: string }> {
  const name = `mcp_consolidation_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const admin = createDataSource({ url: databaseUrl("postgres") });
  await admin.initialize();
  try {
    await admin.query<unknown>(`create database "${name}"`);
  } finally {
    await admin.destroy();
  }
  return { name, url: databaseUrl(name) };
}

async function dropTempDatabase(name: string): Promise<void> {
  const admin = createDataSource({ url: databaseUrl("postgres") });
  await admin.initialize();
  try {
    await queryRows(
      admin,
      `select pg_terminate_backend(pid)
         from pg_stat_activity
        where datname = $1 and pid <> pg_backend_pid()`,
      [name],
    );
    await admin.query<unknown>(`drop database if exists "${name}"`);
  } finally {
    await admin.destroy();
  }
}

async function runMigrationsOn(url: string, list = migrations) {
  const dataSource = createDataSource({ url, migrations: list });
  await dataSource.initialize();
  try {
    return await dataSource.runMigrations({ transaction: "each" });
  } finally {
    await dataSource.destroy();
  }
}

async function withDataSource<T>(url: string, fn: (ds: DataSource) => Promise<T>): Promise<T> {
  const dataSource = createDataSource({ url });
  await dataSource.initialize();
  try {
    return await fn(dataSource);
  } finally {
    await dataSource.destroy();
  }
}

const statusUri = "skill://dukcapil/status-dukcapil/SKILL.md";
const statusTool = {
  name: "dukcapil.get_application_status",
  description: "Cek status pengajuan",
  inputSchema: { type: "object", properties: {} },
  operationClass: "read",
  capabilityMetadata: {
    "gov.gemastik/skillUri": statusUri,
    "gov.gemastik/operationClass": "read",
    "gov.gemastik/operationRole": "read",
  },
};

type SeedOptions = {
  sourceDigest?: string | undefined;
  targetDigest?: string | undefined;
  sourceName?: string | undefined;
  addThirdDuplicate?: boolean | undefined;
};

async function seedDuplicatePair(
  dataSource: DataSource,
  options: SeedOptions = {},
): Promise<{
  sourceId: string;
  targetId: string;
  sourceSkillId: string;
  targetSkillId: string;
  sourceDigest: string;
  targetDigest: string;
  conversationId: string;
  sourceOnlyConversationId: string;
  targetPublishedRevision: number;
}> {
  const adminId = randomUUID();
  const institutionId = randomUUID();
  const agentId = "00000000-0000-4000-8000-000000000001";
  await dataSource.query<unknown>(`insert into auth.users (id, email) values ($1, $2)`, [
    adminId,
    `admin-${adminId}@example.test`,
  ]);
  await dataSource.query<unknown>(
    `insert into public.profiles (id, email, display_name, global_role)
     values ($1, $2, 'Platform Admin', 'platform_admin')`,
    [adminId, `admin-${adminId}@example.test`],
  );
  await dataSource.query<unknown>(
    `insert into public.institutions (id, name, slug, created_by)
     values ($1, 'Dukcapil', 'dukcapil', $2)`,
    [institutionId, adminId],
  );
  await dataSource.query<unknown>(
    `insert into public.agents (id, name, instructions, created_by)
     values ($1, 'GovAgent', 'Bantu warga.', $2)`,
    [agentId, adminId],
  );

  const endpoint = "http://dukcapil-mcp-server:8101/mcp";
  const createConnection = async (name: string, endpointValue = endpoint) => {
    const rows = await queryRows(
      dataSource,
      `select public.create_mcp_connection(
         $1::uuid, 'platform', $2::uuid, 'dukcapil', $3::text, $4::text,
         false, 'none'::public.mcp_auth_type, null, null, null
       ) as id`,
      [adminId, institutionId, name, endpointValue],
    );
    return textOf(rows[0]?.["id"]);
  };
  const targetId = await createConnection("Dukcapil");
  const sourceName = options.sourceName ?? "Antrean";
  const sourceId = await createConnection(sourceName);
  if (options.addThirdDuplicate) {
    await createConnection("Duplikat Lain", "http://DUKCAPIL-MCP-SERVER:8101/mcp/?x=1");
  }

  const sourceDigest = options.sourceDigest ?? "digest-status-1";
  const targetDigest = options.targetDigest ?? "digest-status-1";
  const discover = async (connectionId: string, digest: string) => {
    const skills = [
      {
        uri: statusUri,
        name: "Status Pengajuan Dukcapil",
        description: "Cek status pengajuan",
        instructions: "Gunakan dukcapil.get_application_status.",
        digest,
        publicMetadata: { kind: "status" },
        resources: [],
      },
    ];
    const rows = await queryRows(
      dataSource,
      `select public.replace_mcp_discovery_v2(
         $1::uuid, $2::uuid, $3::jsonb, $4::jsonb,
         '2025-11-25', '{}'::jsonb, '{}'::jsonb
       ) as revision`,
      [adminId, connectionId, JSON.stringify([statusTool]), JSON.stringify(skills)],
    );
    return numberOf(rows[0]?.["revision"]);
  };
  const targetRevision = await discover(targetId, targetDigest);
  const sourceRevision = await discover(sourceId, sourceDigest);
  await queryRows(
    dataSource,
    `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3::integer)`,
    [adminId, targetId, targetRevision],
  );
  await queryRows(
    dataSource,
    `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3::integer)`,
    [adminId, sourceId, sourceRevision],
  );

  const targetSkillId = textOf(
    (
      await queryRows(
        dataSource,
        `select id from public.mcp_skills where connection_id = $1 and uri = $2`,
        [targetId, statusUri],
      )
    )[0]?.["id"],
  );
  const sourceSkillId = textOf(
    (
      await queryRows(
        dataSource,
        `select id from public.mcp_skills where connection_id = $1 and uri = $2`,
        [sourceId, statusUri],
      )
    )[0]?.["id"],
  );

  const conversationId = randomUUID();
  const sourceOnlyConversationId = randomUUID();
  for (const id of [conversationId, sourceOnlyConversationId]) {
    await dataSource.query<unknown>(
      `insert into public.agent_conversations
         (id, binding_hash, institution_id, agent_id, public_state, expires_at)
       values ($1, $2, $3, $4, 'active', now() + interval '1 day')`,
      [id, randomUUID().replace(/-/g, "").repeat(2), institutionId, agentId],
    );
  }
  await dataSource.query<unknown>(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, 'Status Pengajuan Dukcapil', 'Dukcapil', $4, $5, 3)`,
    [conversationId, sourceSkillId, sourceId, sourceRevision, sourceDigest],
  );
  await dataSource.query<unknown>(
    `insert into public.agent_service_candidates
       (conversation_id, skill_id, connection_id, first_served_at, last_served_at)
     values
       ($1, $2, $3, '2026-01-01T01:00:00Z', '2026-01-01T02:00:00Z'),
       ($4, $2, $3, '2026-01-02T03:00:00Z', '2026-01-02T04:00:00Z')`,
    [conversationId, sourceSkillId, sourceId, sourceOnlyConversationId],
  );
  await dataSource.query<unknown>(
    `insert into public.agent_service_candidates
       (conversation_id, skill_id, connection_id, first_served_at, last_served_at)
     values ($1, $2, $3, '2025-12-31T23:00:00Z', '2026-01-01T01:30:00Z')`,
    [conversationId, targetSkillId, targetId],
  );

  return {
    sourceId,
    targetId,
    sourceSkillId,
    targetSkillId,
    sourceDigest,
    targetDigest,
    conversationId,
    sourceOnlyConversationId,
    targetPublishedRevision: targetRevision,
  };
}

describe.skipIf(!baseUrl)("MCP endpoint consolidation migration", () => {
  it("migrates an empty database and is a no-op on re-run", async () => {
    const created = await createTempDatabase();
    try {
      const first = await runMigrationsOn(created.url);
      expect(first.map((migration) => migration.name)).toContain(
        "McpEndpointConsolidation1700000000025",
      );
      const second = await runMigrationsOn(created.url);
      expect(second).toHaveLength(0);

      await withDataSource(created.url, async (ds) => {
        const index = await queryRows(
          ds,
          `select indexdef from pg_indexes
              where schemaname = 'public' and tablename = 'mcp_connections'
                and indexname = 'mcp_connections_endpoint_identity_key'`,
        );
        expect(index[0]?.["indexdef"]).toContain("UNIQUE INDEX");
        const nullable = await queryRows(
          ds,
          `select is_nullable from information_schema.columns
              where table_schema = 'public' and table_name = 'mcp_connections'
                and column_name = 'endpoint_identity'`,
        );
        expect(nullable[0]?.["is_nullable"]).toBe("NO");
      });
    } finally {
      await dropTempDatabase(created.name);
    }
  }, 90_000);

  it("keeps existing connection IDs when there is no duplicate and recalculates identity", async () => {
    const created = await createTempDatabase();
    try {
      await runMigrationsOn(created.url, beforeConsolidation);
      let seeded: { id: string; adminId: string; institutionId: string };
      await withDataSource(created.url, async (ds) => {
        const adminId = randomUUID();
        const institutionId = randomUUID();
        await ds.query<unknown>(`insert into auth.users (id, email) values ($1, $2)`, [
          adminId,
          `single-${adminId}@example.test`,
        ]);
        await ds.query<unknown>(
          `insert into public.profiles (id, email, display_name, global_role)
             values ($1, $2, 'Platform Admin', 'platform_admin')`,
          [adminId, `single-${adminId}@example.test`],
        );
        await ds.query<unknown>(
          `insert into public.institutions (id, name, slug, created_by)
             values ($1, 'Dukcapil', 'dukcapil', $2)`,
          [institutionId, adminId],
        );
        const rows = await queryRows(
          ds,
          `select public.create_mcp_connection(
               $1::uuid, 'platform', $2::uuid, 'dukcapil', 'Dukcapil',
               'https://Example.COM:443/mcp/?source=preflight',
               false, 'none'::public.mcp_auth_type, null, null, null
             ) as id`,
          [adminId, institutionId],
        );
        seeded = { id: textOf(rows[0]?.["id"]), adminId, institutionId };
      });

      const applied = await runMigrationsOn(created.url);
      expect(applied.map((migration) => migration.name)).toEqual([
        "McpEndpointConsolidation1700000000025",
      ]);
      await withDataSource(created.url, async (ds) => {
        const rows = await queryRows(
          ds,
          `select id, endpoint_identity from public.mcp_connections where id = $1`,
          [seeded.id],
        );
        expect(rows[0]).toEqual({
          id: seeded.id,
          endpoint_identity: "https://example.com/mcp",
        });
      });
      expect(await runMigrationsOn(created.url)).toHaveLength(0);
    } finally {
      await dropTempDatabase(created.name);
    }
  }, 90_000);

  it("merges sessions and candidates into the Dukcapil connection and records audit", async () => {
    const created = await createTempDatabase();
    try {
      await runMigrationsOn(created.url, beforeConsolidation);
      let seeded: Awaited<ReturnType<typeof seedDuplicatePair>>;
      await withDataSource(created.url, async (ds) => {
        seeded = await seedDuplicatePair(ds);
      });

      const applied = await runMigrationsOn(created.url);
      expect(applied.map((migration) => migration.name)).toEqual([
        "McpEndpointConsolidation1700000000025",
      ]);

      await withDataSource(created.url, async (ds) => {
        const connections = await queryRows(
          ds,
          `select id, name, published_revision, discovery_revision, endpoint_identity
               from public.mcp_connections order by name`,
        );
        expect(connections).toEqual([
          {
            id: seeded.targetId,
            name: "Dukcapil",
            published_revision: seeded.targetPublishedRevision,
            discovery_revision: seeded.targetPublishedRevision,
            endpoint_identity: "http://127.0.0.1:8101/mcp",
          },
        ]);

        const sessions = await queryRows(
          ds,
          `select active_connection_id, active_skill_id, active_revision_id,
                  active_skill_name, active_institution_name,
                  active_skill_revision, active_digest, activation_version, end_reason
             from public.agent_service_sessions where conversation_id = $1`,
          [seeded.conversationId],
        );
        expect(sessions[0]).toEqual({
          active_connection_id: seeded.targetId,
          active_skill_id: seeded.targetSkillId,
          active_revision_id: seeded.targetSkillId,
          active_skill_name: "Status Pengajuan Dukcapil",
          active_institution_name: "Dukcapil",
          active_skill_revision: seeded.targetPublishedRevision,
          active_digest: seeded.targetDigest,
          activation_version: 3,
          end_reason: null,
        });

        const candidates = await queryRows(
          ds,
          `select conversation_id, skill_id, connection_id, first_served_at, last_served_at
               from public.agent_service_candidates
              where connection_id = $1 order by conversation_id`,
          [seeded.targetId],
        );
        expect(candidates).toHaveLength(2);
        const shared = requiredRow(
          candidates.find((row) => row["conversation_id"] === seeded.conversationId),
        );
        expect(dateOf(shared["first_served_at"]).toISOString()).toBe("2025-12-31T23:00:00.000Z");
        expect(dateOf(shared["last_served_at"]).toISOString()).toBe("2026-01-01T02:00:00.000Z");
        const moved = requiredRow(
          candidates.find((row) => row["conversation_id"] === seeded.sourceOnlyConversationId),
        );
        expect(moved["skill_id"]).toBe(seeded.targetSkillId);
        expect(dateOf(moved["first_served_at"]).toISOString()).toBe("2026-01-02T03:00:00.000Z");
        expect(dateOf(moved["last_served_at"]).toISOString()).toBe("2026-01-02T04:00:00.000Z");
        expect(
          (
            await queryRows(
              ds,
              `select count(*)::int as count from public.agent_service_candidates
                  where connection_id = $1`,
              [seeded.sourceId],
            )
          )[0]?.["count"],
        ).toBe(0);

        const audits = await queryRows(
          ds,
          `select action, object_id, metadata from public.audit_events
              where action in ('mcp.connection_merged', 'mcp.connection_deleted')
              order by id`,
        );
        expect(audits.map((row) => row["action"])).toEqual([
          "mcp.connection_merged",
          "mcp.connection_deleted",
        ]);
        for (const audit of audits) {
          const metadata = recordOf(audit["metadata"]);
          expect(metadata["sourceConnectionId"]).toBe(seeded.sourceId);
          expect(metadata["targetConnectionId"]).toBe(seeded.targetId);
          expect(metadata["sessionsMoved"]).toBe(1);
          expect(metadata["candidatesMoved"]).toBe(2);
          expect(metadata["candidatesMerged"]).toBe(1);
          expect(metadata["candidatesAdded"]).toBe(1);
        }

        const adminId = textOf(
          (
            await queryRows(ds, `select created_by from public.mcp_connections where id = $1`, [
              seeded.targetId,
            ])
          )[0]?.["created_by"],
        );
        const institutionId = textOf(
          (
            await queryRows(ds, `select institution_id from public.mcp_connections where id = $1`, [
              seeded.targetId,
            ])
          )[0]?.["institution_id"],
        );
        await expect(
          queryRows(
            ds,
            `select public.create_mcp_connection(
                 $1::uuid, 'platform', $2::uuid, 'dukcapil', 'Duplikat',
                 'http://DUKCAPIL-MCP-SERVER:8101/mcp/?source=post',
                 false, 'none'::public.mcp_auth_type, null, null, null
               )`,
            [adminId, institutionId],
          ),
        ).rejects.toThrow(/MCP_ENDPOINT_ALREADY_REGISTERED|mcp_connections_endpoint_identity_key/);
        const differentEndpoint = await queryRows(
          ds,
          `select public.create_mcp_connection(
               $1::uuid, 'platform', $2::uuid, 'dukcapil', 'Port Berbeda',
               'http://dukcapil-mcp-server:8102/mcp',
               false, 'none'::public.mcp_auth_type, null, null, null
             ) as id`,
          [adminId, institutionId],
        );
        expect(differentEndpoint[0]?.["id"]).toBeTruthy();
      });
    } finally {
      await dropTempDatabase(created.name);
    }
  }, 90_000);

  it("aborts and rolls back a digest mismatch", async () => {
    const created = await createTempDatabase();
    try {
      await runMigrationsOn(created.url, beforeConsolidation);
      let seeded: Awaited<ReturnType<typeof seedDuplicatePair>>;
      await withDataSource(created.url, async (ds) => {
        seeded = await seedDuplicatePair(ds, {
          sourceDigest: "digest-source",
          targetDigest: "digest-target",
        });
      });
      await expect(runMigrationsOn(created.url)).rejects.toThrow(/MCP_CONSOLIDATION_ABORTED/);
      await withDataSource(created.url, async (ds) => {
        const connections = await queryRows(
          ds,
          `select id, name, published_revision from public.mcp_connections order by name`,
        );
        expect(connections.map((row) => row["name"])).toEqual(["Antrean", "Dukcapil"]);
        const session = await queryRows(
          ds,
          `select active_connection_id, active_skill_id from public.agent_service_sessions
              where conversation_id = $1`,
          [seeded.conversationId],
        );
        expect(session[0]).toEqual({
          active_connection_id: seeded.sourceId,
          active_skill_id: seeded.sourceSkillId,
        });
        const sourceCandidates = await queryRows(
          ds,
          `select count(*)::int as count from public.agent_service_candidates
              where connection_id = $1`,
          [seeded.sourceId],
        );
        expect(sourceCandidates[0]?.["count"]).toBe(2);
        const applied = await queryRows(
          ds,
          `select count(*)::int as count from public.platform_migrations
              where name = 'McpEndpointConsolidation1700000000025'`,
        );
        expect(applied[0]?.["count"]).toBe(0);
      });
    } finally {
      await dropTempDatabase(created.name);
    }
  }, 90_000);

  it("aborts an unknown duplicate group without changing data", async () => {
    const created = await createTempDatabase();
    try {
      await runMigrationsOn(created.url, beforeConsolidation);
      let seeded: Awaited<ReturnType<typeof seedDuplicatePair>>;
      await withDataSource(created.url, async (ds) => {
        seeded = await seedDuplicatePair(ds, { addThirdDuplicate: true });
      });
      await expect(runMigrationsOn(created.url)).rejects.toThrow(
        /MCP_CONSOLIDATION_ABORTED: duplicate endpoint group is not a pair/,
      );
      await withDataSource(created.url, async (ds) => {
        const connections = await queryRows(
          ds,
          `select count(*)::int as count from public.mcp_connections`,
        );
        expect(connections[0]?.["count"]).toBe(3);
        const session = await queryRows(
          ds,
          `select active_connection_id from public.agent_service_sessions
              where conversation_id = $1`,
          [seeded.conversationId],
        );
        expect(session[0]?.["active_connection_id"]).toBe(seeded.sourceId);
      });
    } finally {
      await dropTempDatabase(created.name);
    }
  }, 90_000);

  it("rolls back connections, sessions, candidates, and publication after a late failure", async () => {
    const created = await createTempDatabase();
    try {
      await runMigrationsOn(created.url, beforeConsolidation);
      let seeded: Awaited<ReturnType<typeof seedDuplicatePair>>;
      await withDataSource(created.url, async (ds) => {
        seeded = await seedDuplicatePair(ds);
        await ds.query<unknown>(`
            create or replace function public._test_fail_source_delete()
            returns trigger language plpgsql as $$
            begin
              if old.id = '${seeded.sourceId}'::uuid then
                raise exception 'TEST_FAIL_AFTER_SESSION_MOVE';
              end if;
              return old;
            end;
            $$;
            create trigger _test_fail_source_delete
              before delete on public.mcp_connections
              for each row execute function public._test_fail_source_delete();
          `);
      });
      await expect(runMigrationsOn(created.url)).rejects.toThrow(/TEST_FAIL_AFTER_SESSION_MOVE/);
      await withDataSource(created.url, async (ds) => {
        const connections = await queryRows(
          ds,
          `select id, name, published_revision, discovery_revision
               from public.mcp_connections order by name`,
        );
        expect(connections).toHaveLength(2);
        expect(connections.map((row) => row["name"])).toEqual(["Antrean", "Dukcapil"]);
        const session = await queryRows(
          ds,
          `select active_connection_id, active_skill_id, active_skill_revision, active_digest
               from public.agent_service_sessions where conversation_id = $1`,
          [seeded.conversationId],
        );
        expect(session[0]).toEqual({
          active_connection_id: seeded.sourceId,
          active_skill_id: seeded.sourceSkillId,
          active_skill_revision: 1,
          active_digest: seeded.sourceDigest,
        });
        const sourceCandidates = await queryRows(
          ds,
          `select count(*)::int as count from public.agent_service_candidates
              where connection_id = $1`,
          [seeded.sourceId],
        );
        expect(sourceCandidates[0]?.["count"]).toBe(2);
        const targetCandidates = await queryRows(
          ds,
          `select count(*)::int as count from public.agent_service_candidates
              where connection_id = $1`,
          [seeded.targetId],
        );
        expect(targetCandidates[0]?.["count"]).toBe(1);
        const audits = await queryRows(
          ds,
          `select count(*)::int as count from public.audit_events
              where action = 'mcp.connection_merged'`,
        );
        expect(audits[0]?.["count"]).toBe(0);
        const applied = await queryRows(
          ds,
          `select count(*)::int as count from public.platform_migrations
              where name = 'McpEndpointConsolidation1700000000025'`,
        );
        expect(applied[0]?.["count"]).toBe(0);
      });
    } finally {
      await dropTempDatabase(created.name);
    }
  }, 90_000);
});

describe.skipIf(!baseUrl)("MCP canonical endpoint rule", () => {
  it("aligns canonicalization, recomputes written identities, and rejects duplicates", async () => {
    const created = await createTempDatabase();
    try {
      await runMigrationsOn(created.url);
      await withDataSource(created.url, async (ds) => {
        const canonical = await queryRows(
          ds,
          `select
               private.canonical_mcp_endpoint('http://LOCALHOST:80/mcp/?q=1#frag') as alias,
               private.canonical_mcp_endpoint('https://dukcapil-mcp-server:443/mcp/?q=1') as tls,
               private.canonical_mcp_endpoint('https://example.com:8443/a/b/') as port,
               private.canonical_mcp_endpoint('http://example.com/mcp') as plain`,
        );
        expect(canonical[0]).toEqual({
          alias: "http://127.0.0.1/mcp",
          tls: "https://127.0.0.1/mcp",
          port: "https://example.com:8443/a/b",
          plain: "http://example.com/mcp",
        });

        const adminId = randomUUID();
        const institutionId = randomUUID();
        await ds.query<unknown>(`insert into auth.users (id, email) values ($1, $2)`, [
          adminId,
          `rule-${adminId}@example.test`,
        ]);
        await ds.query<unknown>(
          `insert into public.profiles (id, email, display_name, global_role)
             values ($1, $2, 'Platform Admin', 'platform_admin')`,
          [adminId, `rule-${adminId}@example.test`],
        );
        await ds.query<unknown>(
          `insert into public.institutions (id, name, slug, created_by)
             values ($1, 'Dukcapil', 'dukcapil', $2)`,
          [institutionId, adminId],
        );
        const createdConn = await queryRows(
          ds,
          `select public.create_mcp_connection(
               $1::uuid, 'platform', $2::uuid, 'dukcapil', 'Pertama',
               'https://example.com/mcp',
               false, 'none'::public.mcp_auth_type, null, null, null
             ) as id`,
          [adminId, institutionId],
        );
        const firstId = textOf(createdConn[0]?.["id"]);

        await ds.query<unknown>(
          `update public.mcp_connections
                set endpoint_identity = 'https://spoofed.example.test/other'
              where id = $1`,
          [firstId],
        );
        expect(
          (
            await queryRows(
              ds,
              `select endpoint_identity from public.mcp_connections where id = $1`,
              [firstId],
            )
          )[0]?.["endpoint_identity"],
        ).toBe("https://example.com/mcp");

        await expect(
          queryRows(
            ds,
            `select public.create_mcp_connection(
                 $1::uuid, 'platform', $2::uuid, 'dukcapil', 'Kedua',
                 'https://EXAMPLE.com:443/mcp/?x=1',
                 false, 'none'::public.mcp_auth_type, null, null, null
               )`,
            [adminId, institutionId],
          ),
        ).rejects.toThrow(/MCP_ENDPOINT_ALREADY_REGISTERED|mcp_connections_endpoint_identity_key/);

        const different = await queryRows(
          ds,
          `select public.create_mcp_connection(
               $1::uuid, 'platform', $2::uuid, 'dukcapil', 'Port Lain',
               'https://example.com:8443/mcp',
               false, 'none'::public.mcp_auth_type, null, null, null
             ) as id`,
          [adminId, institutionId],
        );
        expect(different[0]?.["id"]).toBeTruthy();

        await expect(
          queryRows(
            ds,
            `update public.mcp_connections
                  set endpoint = 'https://example.com:8443/mcp/'
                where id = $1`,
            [firstId],
          ),
        ).rejects.toThrow(/MCP_ENDPOINT_ALREADY_REGISTERED|mcp_connections_endpoint_identity_key/);

        await expect(
          queryRows(ds, `update public.mcp_connections set endpoint = '   ' where id = $1`, [
            firstId,
          ]),
        ).rejects.toThrow(/MCP_ENDPOINT_IDENTITY_REQUIRED/);
      });
    } finally {
      await dropTempDatabase(created.name);
    }
  }, 90_000);
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function recordArrayOf(value: unknown): Record<string, unknown>[] {
  if (!isUnknownArray(value)) throw new Error("Hasil query bukan array");
  return value.map((entry) => {
    if (!isRecord(entry)) throw new Error("Baris query bukan objek");
    return entry;
  });
}

async function queryRows(
  dataSource: Pick<DataSource, "query">,
  sql: string,
  parameters?: unknown[],
): Promise<Record<string, unknown>[]> {
  const raw: unknown = await dataSource.query(sql, parameters);
  return recordArrayOf(raw);
}

function textOf(value: unknown): string {
  if (typeof value !== "string") throw new Error("Nilai bukan teks");
  return value;
}

function recordOf(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Nilai bukan objek");
  return value;
}

function requiredRow(row: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!row) throw new Error("Baris tidak tersedia");
  return row;
}

function dateOf(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(textOf(value));
  if (!Number.isFinite(date.getTime())) throw new Error("Tanggal tidak valid");
  return date;
}

function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Nilai bukan angka");
  return value;
}
