import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import type { DataSource, QueryRunner } from "typeorm";
import { maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];

describe.skipIf(!url)("service offer unavailable invariant", () => {
  let dataSource: DataSource;
  let runner: QueryRunner;

  const ids = {
    admin: "90000000-0000-4000-8000-000000000001",
    institution: "90000000-0000-4000-8000-000000000002",
    connection: "90000000-0000-4000-8000-000000000003",
    agent: "00000000-0000-4000-8000-000000000001",
    conversation: "90000000-0000-4000-8000-000000000005",
    otherConversation: "90000000-0000-4000-8000-000000000006",
  };
  const skillUris = ["skill://probe/active/SKILL.md", "skill://probe/next/SKILL.md"];
  const tools = skillUris.map((uri, index) => ({
    name: `probe.tool_${String(index)}`,
    description: "Probe tool",
    inputSchema: { type: "object", properties: {} },
    operationClass: "read",
    capabilityMetadata: {
      "gov.gemastik/skillUri": uri,
      "gov.gemastik/operationClass": "read",
      "gov.gemastik/operationRole": "read",
    },
  }));
  const skills = skillUris.map((uri, index) => ({
    uri,
    name: index === 0 ? "Layanan Lama" : "Layanan Baru",
    description: "Layanan uji",
    instructions: "Gunakan tool.",
    digest: `digest-${String(index + 1)}`,
    resources: [],
  }));
  let activeSkillId: string;
  let nextSkillId: string;
  let activationVersion = 0;

  const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
    runner.manager.query<T[]>(sql, params);

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();

    await q(`insert into auth.users (id, email) values ($1, 'offer-probe@example.test')`, [
      ids.admin,
    ]);
    await q(
      `insert into public.profiles (id, email, display_name, global_role)
       values ($1, 'offer-probe@example.test', 'Offer Probe', 'platform_admin')`,
      [ids.admin],
    );
    await q(
      `insert into public.institutions (id, name, slug, created_by)
       values ($1, 'Instansi Probe', 'probe-offer-unavailable', $2)`,
      [ids.institution, ids.admin],
    );
    const createdConnection = await q<{ create_mcp_connection: string }>(
      `select public.create_mcp_connection(
         $1::uuid, 'platform', $2::uuid, $3::text, $4::text, $5::text,
         false, 'none'::public.mcp_auth_type, null, null, null
       ) as create_mcp_connection`,
      [
        ids.admin,
        ids.institution,
        "probe-offer-unavailable",
        "Probe",
        "https://probe.example.test/mcp",
      ],
    );
    await q(`update public.mcp_connections set id = $2 where id = $1`, [
      requiredValue(createdConnection[0]).create_mcp_connection,
      ids.connection,
    ]);
    const discovered = await q<{ replace_mcp_discovery_v2: number }>(
      `select public.replace_mcp_discovery_v2(
         $1::uuid, $2::uuid, $3::jsonb, $4::jsonb, '2025-11-25', '{}'::jsonb, '{}'::jsonb
       )`,
      [ids.admin, ids.connection, JSON.stringify(tools), JSON.stringify(skills)],
    );
    const revision = requiredValue(discovered[0]).replace_mcp_discovery_v2;
    await q(`select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`, [
      ids.admin,
      ids.connection,
      revision,
    ]);
    const skillRows = await q<{ id: string; uri: string }>(
      `select id, uri from public.mcp_skills
        where connection_id = $1 and uri = any($2::text[])`,
      [ids.connection, skillUris],
    );
    activeSkillId = requiredValue(skillRows.find((row) => row.uri === skillUris[0])).id;
    nextSkillId = requiredValue(skillRows.find((row) => row.uri === skillUris[1])).id;

    await q(
      `insert into public.agents (id, name, instructions, created_by)
       values ($1, 'Probe Agent', 'Bantu warga.', $2)
       on conflict (id) do nothing`,
      [ids.agent, ids.admin],
    );
    for (const [id, binding] of [
      [ids.conversation, "d".repeat(64)],
      [ids.otherConversation, "e".repeat(64)],
    ]) {
      await q(
        `insert into public.agent_conversations
           (id, binding_hash, institution_id, agent_id, public_state, expires_at)
         values ($1, $2, $3, $4, 'active', now() + interval '1 day')`,
        [id, binding, ids.institution, ids.agent],
      );
    }
    for (const conversationId of [ids.conversation, ids.otherConversation]) {
      await q(
        `insert into public.agent_service_candidates (conversation_id, skill_id, connection_id)
         values ($1::uuid, $2::uuid, $3::uuid), ($1::uuid, $4::uuid, $3::uuid)
         on conflict do nothing`,
        [conversationId, activeSkillId, ids.connection, nextSkillId],
      );
    }
    const accepted = await q<{ id: string }>(
      `select (public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-1',
         'Layanan Lama', 'Instansi Probe', '', 0
       )).id`,
      [ids.conversation, activeSkillId, ids.connection, revision],
    );
    const decision = await q<{ outcome: string; activation_version: number }>(
      `select outcome, activation_version
         from public.decide_agent_service_offer($1::uuid, $2::uuid, true)`,
      [ids.conversation, requiredValue(accepted[0]).id],
    );
    expect(decision[0]).toEqual({ outcome: "accepted", activation_version: 1 });
    activationVersion = 1;
  });

  afterAll(async () => {
    const activeRunner = maybeValue(runner);
    const source = maybeValue(dataSource);
    await activeRunner?.rollbackTransaction();
    await activeRunner?.release();
    await source?.destroy();
  });

  async function createPendingOffer(conversationId = ids.conversation) {
    const rows = await q<{ id: string; activation_version: number }>(
      `select id, activation_version from public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, 1, 'digest-2',
         'Layanan Baru', 'Instansi Probe', '', $4::integer
       )`,
      [conversationId, nextSkillId, ids.connection, activationVersion],
    );
    return rows[0];
  }

  it("closes only the checked pending offer without changing active service or version", async () => {
    const offer = await createPendingOffer();
    expect(requiredValue(offer).activation_version).toBe(1);

    const wrongConversation = await q<{ outcome: string }>(
      `select outcome from public.close_agent_service_offer_unavailable($1::uuid, $2::uuid, $3::integer)`,
      [ids.otherConversation, requiredValue(offer).id, activationVersion],
    );
    expect(requiredValue(wrongConversation[0]).outcome).toBe("stale");

    const wrongVersion = await q<{ outcome: string }>(
      `select outcome from public.close_agent_service_offer_unavailable($1::uuid, $2::uuid, $3::integer)`,
      [ids.conversation, requiredValue(offer).id, 0],
    );
    expect(requiredValue(wrongVersion[0]).outcome).toBe("stale");

    const stillPending = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [requiredValue(offer).id],
    );
    expect(requiredValue(stillPending[0]).state).toBe("pending");

    const closed = await q<{
      outcome: string;
      activation_version: number;
      skill_id: string | null;
      service_name: string | null;
    }>(
      `select outcome, activation_version, skill_id, service_name
         from public.close_agent_service_offer_unavailable($1::uuid, $2::uuid, $3::integer)`,
      [ids.conversation, requiredValue(offer).id, activationVersion],
    );
    expect(closed[0]).toMatchObject({
      outcome: "unavailable",
      activation_version: 1,
      skill_id: activeSkillId,
      service_name: "Layanan Lama",
    });

    const offerState = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [requiredValue(offer).id],
    );
    expect(requiredValue(offerState[0]).state).toBe("unavailable");

    const session = await q<{ active_skill_id: string; activation_version: number }>(
      `select active_skill_id, activation_version
         from public.agent_service_sessions where conversation_id = $1`,
      [ids.conversation],
    );
    expect(session[0]).toEqual({ active_skill_id: activeSkillId, activation_version: 1 });

    const drafts = await q<{ count: number }>(
      `select count(*)::int as count from public.agent_form_drafts where conversation_id = $1`,
      [ids.conversation],
    );
    expect(requiredValue(drafts[0]).count).toBe(0);

    const replay = await q<{ outcome: string }>(
      `select outcome from public.close_agent_service_offer_unavailable($1::uuid, $2::uuid, $3::integer)`,
      [ids.conversation, requiredValue(offer).id, activationVersion],
    );
    expect(requiredValue(replay[0]).outcome).toBe("stale");
  });

  it("marks an expired offer as expired instead of unavailable", async () => {
    const offer = await createPendingOffer();
    if (!offer) throw new Error("Missing offer");
    await q(
      `update public.agent_service_offers set expires_at = now() - interval '1 minute'
        where id = $1`,
      [offer.id],
    );
    const result = await q<{ outcome: string }>(
      `select outcome from public.close_agent_service_offer_unavailable($1::uuid, $2::uuid, $3::integer)`,
      [ids.conversation, offer.id, activationVersion],
    );
    expect(requiredValue(result[0]).outcome).toBe("expired");
    const state = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [offer.id],
    );
    expect(requiredValue(state[0]).state).toBe("expired");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
