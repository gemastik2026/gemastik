import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import type { DataSource, QueryRunner } from "typeorm";
import { errorMessage, maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];

describe.skipIf(!url)("MCP publication and ownership SQL", () => {
  let dataSource: DataSource;
  let runner: QueryRunner;

  const ids = {
    platformAdmin: "10000000-0000-4000-8000-000000000001",
    institutionAdminA: "10000000-0000-4000-8000-000000000002",
    institutionAdminB: "10000000-0000-4000-8000-000000000003",
    institutionA: "20000000-0000-4000-8000-000000000001",
    institutionB: "20000000-0000-4000-8000-000000000002",
    connectionA: "30000000-0000-4000-8000-000000000001",
    connectionB: "30000000-0000-4000-8000-000000000002",
    connectionC: "30000000-0000-4000-8000-000000000003",
    conversationA: "40000000-0000-4000-8000-000000000001",
    conversationB: "40000000-0000-4000-8000-000000000002",
    conversationGlobal: "40000000-0000-4000-8000-000000000003",
    agent: "00000000-0000-4000-8000-000000000001",
  };

  const skillUri = "skill://dukcapil/ktp/SKILL.md";
  const tools = [
    {
      name: "ktp.status",
      description: "Cek status KTP",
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
      name: "Status KTP",
      description: "Cek status KTP",
      instructions: "Gunakan tool ktp.status.",
      digest: "digest-1",
      resources: [],
    },
  ];

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();

    for (const [id, email] of [
      [ids.platformAdmin, "platform@example.test"],
      [ids.institutionAdminA, "admin.a@example.test"],
      [ids.institutionAdminB, "admin.b@example.test"],
    ]) {
      await runner.query(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
      await runner.query(
        `insert into public.profiles (id, email, display_name, global_role)
         values ($1, $2, $3, $4)`,
        [id, email, email, id === ids.platformAdmin ? "platform_admin" : null],
      );
    }
    for (const [id, name, slug] of [
      [ids.institutionA, "Dukcapil", "dukcapil-sql"],
      [ids.institutionB, "DPMPTSP", "dpmptsp-sql"],
    ]) {
      await runner.query(
        `insert into public.institutions (id, name, slug, created_by) values ($1, $2, $3, $4)`,
        [id, name, slug, ids.platformAdmin],
      );
    }
    await runner.query(
      `insert into public.institution_members (institution_id, user_id, role, status)
       values ($1, $2, 'institution_admin', 'active'), ($3, $4, 'institution_admin', 'active')`,
      [ids.institutionA, ids.institutionAdminA, ids.institutionB, ids.institutionAdminB],
    );
    await runner.query(
      `insert into public.agents (id, name, instructions, created_by)
       values ($1, 'GovAgent', 'Bantu warga.', $2)
       on conflict (id) do nothing`,
      [ids.agent, ids.platformAdmin],
    );
    for (const [id, institutionId, binding] of [
      [ids.conversationA, ids.institutionA, "a".repeat(64)],
      [ids.conversationB, ids.institutionB, "b".repeat(64)],
      [ids.conversationGlobal, null, "c".repeat(64)],
    ]) {
      await runner.query(
        `insert into public.agent_conversations
           (id, binding_hash, institution_id, agent_id, public_state, expires_at)
         values ($1, $2, $3, $4, 'active', now() + interval '1 day')`,
        [id, binding, institutionId, ids.agent],
      );
    }
    for (const [id, slug, name, endpoint] of [
      [ids.connectionA, "dukcapil-sql", "Dukcapil", "https://a.example.test/mcp"],
      [ids.connectionB, "dukcapil-sql", "Antrean", "https://b.example.test/mcp"],
      [ids.connectionC, "dukcapil-sql", "Tugas", "https://c.example.test/mcp"],
    ]) {
      await runner.query(
        `select public.create_mcp_connection(
           $1::uuid, 'platform', $2::uuid, $3::text, $4::text, $5::text,
           false, 'none'::public.mcp_auth_type, null, null, null
         )`,
        [ids.platformAdmin, ids.institutionA, slug, name, endpoint],
      );
      await runner.query(
        `update public.mcp_connections set id = $2 where name = $1 and institution_id = $3`,
        [name, id, ids.institutionA],
      );
    }
  });

  afterAll(async () => {
    const activeRunner = maybeValue(runner);
    const source = maybeValue(dataSource);
    await activeRunner?.rollbackTransaction();
    await activeRunner?.release();
    await source?.destroy();
  });

  async function seedCandidate(conversationId: string, skillId: string, connectionId: string) {
    await runner.query(
      `insert into public.agent_service_candidates (conversation_id, skill_id, connection_id)
       values ($1::uuid, $2::uuid, $3::uuid)
       on conflict do nothing`,
      [conversationId, skillId, connectionId],
    );
  }

  let savepoint = 0;
  const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
    runner.manager.query<T[]>(sql, params);
  async function expectReject(sql: string, params: unknown[], pattern: RegExp) {
    const name = `expect_${String(++savepoint)}`;
    await runner.query(`savepoint ${name}`);
    let message = "";
    try {
      await runner.query(sql, params);
    } catch (error) {
      message = errorMessage(error);
    }
    await runner.query(`rollback to savepoint ${name}`);
    expect(message).toMatch(pattern);
  }

  it("publishes only a discovered revision, isolates owners and preserves item choices", async () => {
    const discover = (connectionId: string, payload = tools, skillPayload = skills) =>
      q<{ replace_mcp_discovery_v2: number }>(
        `select public.replace_mcp_discovery_v2(
           $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, '2025-11-25', '{}'::jsonb, '{}'::jsonb
         )`,
        [ids.platformAdmin, connectionId, JSON.stringify(payload), JSON.stringify(skillPayload)],
      );

    const revisionA = requiredValue((await discover(ids.connectionA))[0]).replace_mcp_discovery_v2;
    const revisionB = requiredValue((await discover(ids.connectionB))[0]).replace_mcp_discovery_v2;
    expect(revisionA).toBe(1);
    expect(revisionB).toBe(1);

    const skillA = requiredValue(
      (
        await q<{ id: string }>(
          `select id from public.mcp_skills where connection_id = $1 and uri = $2`,
          [ids.connectionA, skillUri],
        )
      )[0],
    ).id;

    const activeTools = await q<{ connection_id: string }>(
      `select connection_id from public.mcp_tools
        where name = 'ktp.status' and is_active order by connection_id`,
    );
    expect(activeTools).toHaveLength(2);

    await expectReject(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, 99)`,
      [ids.platformAdmin, ids.connectionA],
      /MCP_PUBLICATION_REVISION_CONFLICT/,
    );
    await expectReject(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.institutionAdminB, ids.connectionA, revisionA],
      /RESOURCE_SCOPE_FORBIDDEN/,
    );

    const published = (
      await q<{ published_revision: number }>(
        `select (public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)).published_revision`,
        [ids.platformAdmin, ids.connectionA, revisionA],
      )
    )[0];
    expect(requiredValue(published).published_revision).toBe(revisionA);

    await runner.query(
      `select public.record_mcp_health($1::uuid, $2::uuid, 'unhealthy'::public.connection_status, '{}'::jsonb)`,
      [ids.platformAdmin, ids.connectionA],
    );
    const afterHealth = await q<{ published_revision: number | null }>(
      `select published_revision from public.mcp_connections where id = $1`,
      [ids.connectionA],
    );
    expect(requiredValue(afterHealth[0]).published_revision).toBe(revisionA);

    const toolA = await q<{ id: string }>(
      `select id from public.mcp_tools
        where connection_id = $1 and name = 'ktp.status' and is_active`,
      [ids.connectionA],
    );
    await runner.query(`select public.set_mcp_tool_active($1::uuid, $2::uuid, $3::uuid, false)`, [
      ids.platformAdmin,
      ids.connectionA,
      requiredValue(toolA[0]).id,
    ]);
    const revisionA2 = requiredValue(
      (
        await discover(ids.connectionA, [
          { ...requiredValue__(tools[0]), description: "Cek status KTP v2" },
        ])
      )[0],
    ).replace_mcp_discovery_v2;
    expect(revisionA2).toBe(revisionA + 1);
    const disabled = await q<{ is_active: boolean; admin_disabled: boolean }>(
      `select is_active, admin_disabled from public.mcp_tools
        where connection_id = $1 and discovery_revision = $2`,
      [ids.connectionA, revisionA2],
    );
    expect(disabled[0]).toMatchObject({ is_active: false, admin_disabled: true });

    const pinned = await q<{ published_revision: number }>(
      `select published_revision from public.mcp_connections where id = $1`,
      [ids.connectionA],
    );
    expect(requiredValue(pinned[0]).published_revision).toBe(revisionA);

    await expectReject(
      `select public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-2',
         'Status KTP', 'Dukcapil', '', 0
       )`,
      [ids.conversationA, skillA, ids.connectionA, revisionA2],
      /SERVICE_OFFER_UNAVAILABLE/,
    );

    await expectReject(
      `select public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-1',
         'Status KTP', 'Dukcapil', '', 0
       )`,
      [ids.conversationB, skillA, ids.connectionA, revisionA],
      /SERVICE_OFFER_UNAVAILABLE/,
    );

    for (const conversationId of [ids.conversationA, ids.conversationGlobal]) {
      await seedCandidate(conversationId, skillA, ids.connectionA);
      const offer = await q<{ id: string }>(
        `select (public.create_agent_service_offer(
           $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-1',
           'Status KTP', 'Dukcapil', '', 0
         )).id`,
        [conversationId, skillA, ids.connectionA, revisionA],
      );
      expect(requiredValue(offer[0]).id).toBeTruthy();
      const decision = await q<{ outcome: string }>(
        `select outcome from public.decide_agent_service_offer($1::uuid, $2::uuid, true)`,
        [conversationId, requiredValue(offer[0]).id],
      );
      expect(requiredValue(decision[0]).outcome).toBe("accepted");
    }

    const withdrew = (
      await q<{ published_revision: number | null }>(
        `select (public.set_mcp_connection_publication($1::uuid, $2::uuid, false, $3)).published_revision`,
        [ids.platformAdmin, ids.connectionA, revisionA],
      )
    )[0];
    if (!withdrew) throw new Error("Missing withdrew");
    expect(withdrew.published_revision).toBeNull();
    const session = await q<{ active_skill_id: string | null }>(
      `select active_skill_id from public.agent_service_sessions where conversation_id = $1`,
      [ids.conversationA],
    );
    expect(requiredValue(session[0]).active_skill_id).toBeNull();
    await expectReject(
      `select public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-1',
         'Status KTP', 'Dukcapil', '', 0
       )`,
      [ids.conversationA, skillA, ids.connectionA, revisionA],
      /SERVICE_OFFER_UNAVAILABLE/,
    );

    const toolA2 = await q<{ id: string }>(
      `select id from public.mcp_tools
        where connection_id = $1 and name = 'ktp.status' and discovery_revision = $2`,
      [ids.connectionA, revisionA2],
    );
    await runner.query(`select public.set_mcp_tool_active($1::uuid, $2::uuid, $3::uuid, true)`, [
      ids.platformAdmin,
      ids.connectionA,
      requiredValue(toolA2[0]).id,
    ]);
    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.platformAdmin, ids.connectionA, revisionA2],
    );
    await runner.query(
      `select public.update_mcp_connection(
         $1::uuid, $2::uuid, 'Dukcapil', 'https://a2.example.test/mcp', false,
         'none'::public.mcp_auth_type, true, null, null, null
       )`,
      [ids.platformAdmin, ids.connectionA],
    );
    const changed = await q<{
      published_revision: number | null;
      discovery_revision: number;
    }>(`select published_revision, discovery_revision from public.mcp_connections where id = $1`, [
      ids.connectionA,
    ]);
    expect(requiredValue(changed[0]).published_revision).toBeNull();
    expect(requiredValue(changed[0]).discovery_revision).toBe(revisionA2 + 1);

    await expectReject(
      `select public.create_mcp_connection(
         $1::uuid, 'platform', $2::uuid, 'dpmptsp-sql', 'Alias', 'https://b.example.test/mcp',
         false, 'none'::public.mcp_auth_type, null, null, null
       )`,
      [ids.platformAdmin, ids.institutionB],
      /MCP_ENDPOINT_ALREADY_REGISTERED/,
    );

    await expectReject(
      `update public.mcp_connections set institution_id = $2 where id = $1`,
      [ids.connectionA, ids.institutionB],
      /RESOURCE_OWNER_IMMUTABLE/,
    );
  });

  it("keeps the published tool set active while a newer discovery is a draft", async () => {
    const discover = (connectionId: string, payload = tools, skillPayload = skills) =>
      q<{ replace_mcp_discovery_v2: number }>(
        `select public.replace_mcp_discovery_v2(
           $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, '2025-11-25', '{}'::jsonb, '{}'::jsonb
         )`,
        [ids.platformAdmin, connectionId, JSON.stringify(payload), JSON.stringify(skillPayload)],
      );

    const published = requiredValue((await discover(ids.connectionB))[0]).replace_mcp_discovery_v2;
    if (!published) throw new Error("Missing published");
    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.platformAdmin, ids.connectionB, published],
    );
    const draft = requiredValue(
      (
        await discover(ids.connectionB, [
          { ...requiredValue__(tools[0]), description: "Cek status KTP v2" },
        ])
      )[0],
    ).replace_mcp_discovery_v2;
    expect(draft).toBe(published + 1);

    const served = await q<{ name: string; is_active: boolean }>(
      `select t.name, t.is_active
         from public.mcp_tools t
         join public.mcp_connections c on c.id = t.connection_id
        where t.connection_id = $1
          and t.discovery_revision = c.published_revision
        order by t.name`,
      [ids.connectionB],
    );
    expect(served).toEqual([{ name: "ktp.status", is_active: true }]);

    const draftTools = await q<{ name: string; is_active: boolean }>(
      `select name, is_active from public.mcp_tools
        where connection_id = $1 and discovery_revision = $2`,
      [ids.connectionB, draft],
    );
    expect(draftTools).toEqual([{ name: "ktp.status", is_active: true }]);
  });

  it("keeps published skills, applies tool switches across revisions and rejects stale withdraw", async () => {
    const buktiUri = "skill://dukcapil/bukti/SKILL.md";
    const twoSkills = [
      ...skills,
      {
        uri: buktiUri,
        name: "Bukti Melati",
        description: "Periksa bukti contoh",
        instructions: "Gunakan tool ktp.status.",
        digest: "digest-bukti-1",
        resources: [],
      },
    ];
    const discover = (payload = tools, skillPayload = twoSkills) =>
      q<{ replace_mcp_discovery_v2: number }>(
        `select public.replace_mcp_discovery_v2(
           $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, '2025-11-25', '{}'::jsonb, '{}'::jsonb
         )`,
        [ids.platformAdmin, ids.connectionC, JSON.stringify(payload), JSON.stringify(skillPayload)],
      );
    const r1 = requiredValue((await discover())[0]).replace_mcp_discovery_v2;
    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.platformAdmin, ids.connectionC, r1],
    );

    const r2 = requiredValue(
      (
        await discover(tools, [
          { ...requiredValue__(skills[0]), description: "Cek status KTP versi draft" },
        ])
      )[0],
    ).replace_mcp_discovery_v2;
    expect(r2).toBe(r1 + 1);
    const publishedSkills = await q<{ name: string; is_active: boolean; revision: number }>(
      `select sr.name, s.is_active, sr.revision
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         join public.mcp_skill_revisions sr
           on sr.skill_id = s.id and sr.revision = c.published_revision
        where s.connection_id = $1
        order by sr.name`,
      [ids.connectionC],
    );
    expect(publishedSkills).toEqual([
      { name: "Bukti Melati", is_active: true, revision: r1 },
      { name: "Status KTP", is_active: true, revision: r1 },
    ]);
    const draftSkills = await q<{ name: string }>(
      `select sr.name from public.mcp_skill_revisions sr
        where sr.connection_id = $1 and sr.revision = $2 order by sr.name`,
      [ids.connectionC, r2],
    );
    expect(draftSkills).toEqual([{ name: "Status KTP" }]);

    const draftTool = await q<{ id: string }>(
      `select id from public.mcp_tools
        where connection_id = $1 and name = 'ktp.status' and discovery_revision = $2`,
      [ids.connectionC, r2],
    );
    await runner.query(`select public.set_mcp_tool_active($1::uuid, $2::uuid, $3::uuid, false)`, [
      ids.platformAdmin,
      ids.connectionC,
      requiredValue(draftTool[0]).id,
    ]);
    const disabledRows = await q<{
      discovery_revision: number;
      is_active: boolean;
      admin_disabled: boolean;
    }>(
      `select discovery_revision, is_active, admin_disabled
         from public.mcp_tools
        where connection_id = $1 and name = 'ktp.status'
        order by discovery_revision`,
      [ids.connectionC],
    );
    expect(disabledRows.every((row) => !row.is_active && row.admin_disabled)).toBe(true);
    await runner.query(`select public.set_mcp_tool_active($1::uuid, $2::uuid, $3::uuid, true)`, [
      ids.platformAdmin,
      ids.connectionC,
      requiredValue(draftTool[0]).id,
    ]);
    const restoredRows = await q<{
      discovery_revision: number;
      is_active: boolean;
      admin_disabled: boolean;
    }>(
      `select discovery_revision, is_active, admin_disabled
         from public.mcp_tools
        where connection_id = $1 and name = 'ktp.status'
          and discovery_revision in ($2, $3)
        order by discovery_revision`,
      [ids.connectionC, r1, r2],
    );
    expect(restoredRows.every((row) => row.is_active && !row.admin_disabled)).toBe(true);

    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.platformAdmin, ids.connectionC, r2],
    );
    await expectReject(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, false, $3)`,
      [ids.platformAdmin, ids.connectionC, r1],
      /MCP_PUBLICATION_REVISION_CONFLICT/,
    );
    const stillPublished = await q<{ published_revision: number | null }>(
      `select published_revision from public.mcp_connections where id = $1`,
      [ids.connectionC],
    );
    expect(requiredValue(stillPublished[0]).published_revision).toBe(r2);
    const withdrawn = await q<{ published_revision: number | null }>(
      `select (public.set_mcp_connection_publication($1::uuid, $2::uuid, false, $3)).published_revision`,
      [ids.platformAdmin, ids.connectionC, r2],
    );
    expect(requiredValue(withdrawn[0]).published_revision).toBeNull();
  });

  it("retires sessions and pending offers for skills removed by a new publication", async () => {
    const connectionId = "30000000-0000-4000-8000-000000000004";
    const keepUri = "skill://dukcapil/keep/SKILL.md";
    const removedUri = "skill://dukcapil/removed/SKILL.md";
    const keepConversation = "40000000-0000-4000-8000-000000000004";
    const removedConversation = "40000000-0000-4000-8000-000000000005";
    const pendingConversation = "40000000-0000-4000-8000-000000000006";
    const keepTool = {
      name: "probe.keep",
      description: "Simpan",
      inputSchema: { type: "object", properties: {} },
      operationClass: "read",
      capabilityMetadata: {
        "gov.gemastik/skillUri": keepUri,
        "gov.gemastik/operationClass": "read",
        "gov.gemastik/operationRole": "read",
      },
    };
    const removedTool = {
      ...keepTool,
      name: "probe.removed",
      capabilityMetadata: {
        ...requiredValue___(keepTool.capabilityMetadata),
        "gov.gemastik/skillUri": removedUri,
      },
    };
    const keepSkill = {
      uri: keepUri,
      name: "Layanan Tetap",
      description: "Tetap tersedia",
      instructions: "Gunakan probe.keep.",
      digest: "digest-keep",
      resources: [],
    };
    const removedSkill = {
      uri: removedUri,
      name: "Layanan Hapus",
      description: "Akan dihapus",
      instructions: "Gunakan probe.removed.",
      digest: "digest-removed",
      resources: [],
    };
    const discover = (tools: unknown[], skills: unknown[]) =>
      q<{ replace_mcp_discovery_v2: number }>(
        `select public.replace_mcp_discovery_v2(
           $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, '2025-11-25', '{}'::jsonb, '{}'::jsonb
         )`,
        [ids.platformAdmin, connectionId, JSON.stringify(tools), JSON.stringify(skills)],
      );
    await runner.query(
      `select public.create_mcp_connection(
         $1::uuid, 'platform', $2::uuid, $3::text, $4::text, $5::text,
         false, 'none'::public.mcp_auth_type, null, null, null
       )`,
      [
        ids.platformAdmin,
        ids.institutionA,
        "dukcapil-sql",
        "Revision",
        "https://d.example.test/mcp",
      ],
    );
    await runner.query(
      `update public.mcp_connections set id = $2 where name = $1 and institution_id = $3`,
      ["Revision", connectionId, ids.institutionA],
    );
    for (const [id, binding] of [
      [keepConversation, "d".repeat(64)],
      [removedConversation, "e".repeat(64)],
      [pendingConversation, "f".repeat(64)],
    ]) {
      await runner.query(
        `insert into public.agent_conversations
           (id, binding_hash, institution_id, agent_id, public_state, expires_at)
         values ($1, $2, $3, $4, 'active', now() + interval '1 day')`,
        [id, binding, ids.institutionA, ids.agent],
      );
    }
    const r1 = requiredValue(
      (await discover([keepTool, removedTool], [keepSkill, removedSkill]))[0],
    ).replace_mcp_discovery_v2;
    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.platformAdmin, connectionId, r1],
    );
    const skillRows = await q<{ id: string; uri: string }>(
      `select id, uri from public.mcp_skills
        where connection_id = $1 and uri = any($2::text[])`,
      [connectionId, [keepUri, removedUri]],
    );
    const keepId = requiredValue(skillRows.find((row) => row.uri === keepUri)).id;
    const removedId = requiredValue(skillRows.find((row) => row.uri === removedUri)).id;
    for (const [conversationId, skillId, digest] of [
      [keepConversation, keepId, "digest-keep"],
      [removedConversation, removedId, "digest-removed"],
    ]) {
      await seedCandidate(requiredValue_(conversationId), requiredValue_(skillId), connectionId);
      const offer = await q<{ id: string }>(
        `select (public.create_agent_service_offer(
           $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, $5::text,
           $6::text, 'Dukcapil', '', 0
         )).id`,
        [
          conversationId,
          skillId,
          connectionId,
          r1,
          digest,
          skillId === keepId ? "Layanan Tetap" : "Layanan Hapus",
        ],
      );
      const decision = await q<{ outcome: string }>(
        `select outcome from public.decide_agent_service_offer($1::uuid, $2::uuid, true)`,
        [conversationId, requiredValue(offer[0]).id],
      );
      expect(requiredValue(decision[0]).outcome).toBe("accepted");
    }
    await seedCandidate(pendingConversation, removedId, connectionId);
    const pendingOffer = await q<{ id: string }>(
      `select (public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-removed',
         'Layanan Hapus', 'Dukcapil', '', 0
       )).id`,
      [pendingConversation, removedId, connectionId, r1],
    );

    const r2 = requiredValue((await discover([keepTool], [keepSkill]))[0]).replace_mcp_discovery_v2;
    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.platformAdmin, connectionId, r2],
    );

    const sessions = await q<{
      conversation_id: string;
      active_skill_id: string | null;
      active_skill_revision: number | null;
      end_reason: string | null;
    }>(
      `select conversation_id, active_skill_id, active_skill_revision, end_reason
         from public.agent_service_sessions
        where conversation_id = any($1::uuid[])
        order by conversation_id`,
      [[keepConversation, removedConversation]],
    );
    const keepSession = sessions.find((row) => row.conversation_id === keepConversation);
    const removedSession = sessions.find((row) => row.conversation_id === removedConversation);
    expect(keepSession).toMatchObject({
      active_skill_id: keepId,
      active_skill_revision: r2,
      end_reason: null,
    });
    expect(removedSession?.active_skill_id).toBeNull();
    expect(removedSession?.end_reason).toBe("revoked");

    const offerState = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [requiredValue(pendingOffer[0]).id],
    );
    expect(requiredValue(offerState[0]).state).toBe("unavailable");
    const removedSkillState = await q<{ is_active: boolean; admin_disabled: boolean }>(
      `select is_active, admin_disabled from public.mcp_skills where id = $1`,
      [removedId],
    );
    expect(removedSkillState[0]).toEqual({ is_active: false, admin_disabled: false });
  });

  it("records voluntary vs revoked session endings for recovery notices", async () => {
    const discover = await q<{ replace_mcp_discovery_v2: number }>(
      `select public.replace_mcp_discovery_v2(
         $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, '2025-11-25', '{}'::jsonb, '{}'::jsonb
       )`,
      [ids.platformAdmin, ids.connectionC, JSON.stringify(tools), JSON.stringify(skills)],
    );
    const revision = requiredValue(discover[0]).replace_mcp_discovery_v2;
    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`,
      [ids.platformAdmin, ids.connectionC, revision],
    );
    const skill = (
      await q<{ id: string }>(
        `select id from public.mcp_skills where connection_id = $1 and uri = $2`,
        [ids.connectionC, skillUri],
      )
    )[0];
    if (!skill) throw new Error("Missing skill");
    for (const conversationId of [ids.conversationA, ids.conversationGlobal]) {
      const versionRows = await q<{ activation_version: number }>(
        `select coalesce(
           (select activation_version from public.agent_service_sessions where conversation_id = $1),
           0
         )::int as activation_version`,
        [conversationId],
      );
      const activationVersion = versionRows[0]?.activation_version ?? 0;
      await seedCandidate(conversationId, skill.id, ids.connectionC);
      const offer = (
        await q<{ id: string }>(
          `select (public.create_agent_service_offer(
             $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-1',
             'Status KTP', 'Dukcapil', '', $5::integer
           )).id`,
          [conversationId, skill.id, ids.connectionC, revision, activationVersion],
        )
      )[0];
      if (!offer) throw new Error("Missing offer");
      await q(`select * from public.decide_agent_service_offer($1::uuid, $2::uuid, true)`, [
        conversationId,
        offer.id,
      ]);
    }
    await runner.query(`select public.end_agent_service($1::uuid)`, [ids.conversationA]);
    await runner.query(
      `select public.set_mcp_connection_publication($1::uuid, $2::uuid, false, $3)`,
      [ids.platformAdmin, ids.connectionC, revision],
    );
    const reasons = await q<{ conversation_id: string; end_reason: string | null }>(
      `select conversation_id, end_reason from public.agent_service_sessions
        where conversation_id in ($1, $2) order by conversation_id`,
      [ids.conversationA, ids.conversationGlobal],
    );
    expect(reasons).toEqual([
      { conversation_id: ids.conversationA, end_reason: "voluntary" },
      { conversation_id: ids.conversationGlobal, end_reason: "revoked" },
    ]);
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue__<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue___<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
