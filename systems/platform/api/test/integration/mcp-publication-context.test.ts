import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import { McpService } from "../../src/mcp/mcp.service";
import type { DataSource } from "typeorm";
import { instantiate, maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];

describe.skipIf(!url)("MCP publication workspace context isolation", () => {
  let dataSource: DataSource;
  let service: McpService;
  const suffix = randomUUID().slice(0, 8);
  const ids = {
    platformAdmin: randomUUID(),
    institutionA: randomUUID(),
    institutionB: randomUUID(),
    connectionPublished: randomUUID(),
    connectionDraft: randomUUID(),
  };
  const endpointBase = `https://ctx-${suffix}.example.test`;
  const skillUri = `skill://ctx-${suffix}/status/SKILL.md`;
  const tools = [
    {
      name: "ctx.status",
      description: "Cek status konteks",
      inputSchema: { type: "object", properties: {} },
      operationClass: "read",
      capabilityMetadata: {
        "gov.gemastik/skillUri": skillUri,
        "gov.gemastik/operationClass": "read",
        "gov.gemastik/operationRole": "read",
      },
    },
  ];
  const skills = [
    {
      uri: skillUri,
      name: "Status Konteks",
      description: "Cek status konteks",
      instructions: "Gunakan tool ctx.status.",
      digest: "digest-ctx-1",
      resources: [],
    },
  ];

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();

    for (const [email] of [[`platform-${suffix}@example.test`]]) {
      await dataSource.query(`insert into auth.users (id, email) values ($1, $2)`, [
        ids.platformAdmin,
        email,
      ]);
      await dataSource.query(
        `insert into public.profiles (id, email, display_name, global_role)
         values ($1, $2, $3, 'platform_admin')`,
        [ids.platformAdmin, email, email],
      );
    }
    for (const [id, name, slug] of [
      [ids.institutionA, "Instansi Konteks A", `ctx-a-${suffix}`],
      [ids.institutionB, "Instansi Konteks B", `ctx-b-${suffix}`],
    ]) {
      await dataSource.query(
        `insert into public.institutions (id, name, slug, created_by) values ($1, $2, $3, $4)`,
        [id, name, slug, ids.platformAdmin],
      );
    }
    for (const [id, name, endpoint] of [
      [ids.connectionPublished, "Konteks Terbit", `${endpointBase}/published/mcp`],
      [ids.connectionDraft, "Konteks Draf", `${endpointBase}/draft/mcp`],
    ]) {
      const rows = await dataSource.query<Array<{ create_mcp_connection: string }>>(
        `select public.create_mcp_connection(
           $1::uuid, 'platform', $2::uuid, $3::text, $4::text, $5::text,
           false, 'none'::public.mcp_auth_type, null, null, null
         ) as create_mcp_connection`,
        [ids.platformAdmin, ids.institutionA, `ctx-a-${suffix}`, name, endpoint],
      );
      const created = rows[0]?.create_mcp_connection;
      await dataSource.query(`update public.mcp_connections set id = $2 where id = $1`, [
        created,
        id,
      ]);
      await dataSource.query(
        `select public.replace_mcp_discovery_v2(
           $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, '2025-11-25', '{}'::jsonb, '{}'::jsonb
         )`,
        [ids.platformAdmin, id, JSON.stringify(tools), JSON.stringify(skills)],
      );
    }
    await dataSource.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, 1)`,
      [ids.platformAdmin, ids.connectionPublished],
    );
    const configService = {
      getOrThrow: () => ({ MCP_CREDENTIAL_KEY_BASE64: Buffer.alloc(32).toString("base64") }),
    };
    service = instantiate(McpService, [dataSource, configService]);
  });

  afterAll(async () => {
    const source = maybeValue(dataSource);
    if (source) {
      await source
        .transaction(async (manager) => {
          await manager.query(`set local session_replication_role = replica`);
          await manager.query(
            `delete from public.audit_events
              where institution_id = any($1::uuid[]) or actor_id = $2`,
            [[ids.institutionA, ids.institutionB], ids.platformAdmin],
          );
          await manager.query(`set local session_replication_role = origin`);
          await manager.query(`delete from public.mcp_connections where id = any($1::uuid[])`, [
            [ids.connectionPublished, ids.connectionDraft],
          ]);
          await manager.query(
            `delete from public.knowledge_spaces where institution_id = any($1::uuid[])`,
            [[ids.institutionA, ids.institutionB]],
          );
          await manager.query(`delete from public.institutions where id = any($1::uuid[])`, [
            [ids.institutionA, ids.institutionB],
          ]);
          await manager.query(`delete from public.profiles where id = $1`, [ids.platformAdmin]);
          await manager.query(`delete from auth.users where id = $1`, [ids.platformAdmin]);
        })
        .catch(() => undefined);
      await source.destroy();
    }
  });

  it("rejects publish and withdraw through the wrong workspace before mutation", async () => {
    const countAudit = async (action: string, connectionId: string) => {
      const rows = await dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count from public.audit_events
          where action = $1 and object_id = $2`,
        [action, connectionId],
      );
      return Number(rows[0]?.count ?? "0");
    };

    await expect(
      service.setPublication({
        actorId: ids.platformAdmin,
        institutionId: ids.institutionB,
        connectionId: ids.connectionPublished,
        published: false,
        expectedPublishedRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 404, code: "MCP_CONNECTION_NOT_FOUND" });
    const publishedAfterReject = await dataSource.query<
      Array<{ published_revision: number | null }>
    >(`select published_revision from public.mcp_connections where id = $1`, [
      ids.connectionPublished,
    ]);
    expect(publishedAfterReject[0]?.published_revision).toBe(1);
    expect(await countAudit("mcp.connection_unpublished", ids.connectionPublished)).toBe(0);

    await expect(
      service.setPublication({
        actorId: ids.platformAdmin,
        institutionId: ids.institutionB,
        connectionId: ids.connectionDraft,
        published: true,
        expectedDiscoveryRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 404, code: "MCP_CONNECTION_NOT_FOUND" });
    const draftAfterReject = await dataSource.query<Array<{ published_revision: number | null }>>(
      `select published_revision from public.mcp_connections where id = $1`,
      [ids.connectionDraft],
    );
    expect(draftAfterReject[0]?.published_revision).toBeNull();
    expect(await countAudit("mcp.connection_published", ids.connectionDraft)).toBe(0);

    const published = await service.setPublication({
      actorId: ids.platformAdmin,
      institutionId: ids.institutionA,
      connectionId: ids.connectionDraft,
      published: true,
      expectedDiscoveryRevision: 1,
    });
    expect(published.connection.publication.publishedRevision).toBe(1);
    expect(await countAudit("mcp.connection_published", ids.connectionDraft)).toBe(1);
  });
});
