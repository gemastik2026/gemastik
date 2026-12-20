import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import type { DataSource, QueryRunner } from "typeorm";
import { maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];

describe.skipIf(!url)("service offer history and decision invariants", () => {
  let dataSource: DataSource;
  let runner: QueryRunner;

  const ids = {
    admin: "91000000-0000-4000-8000-000000000001",
    institution: "91000000-0000-4000-8000-000000000002",
    connection: "91000000-0000-4000-8000-000000000003",
    agent: "00000000-0000-4000-8000-000000000001",
    conversation: "91000000-0000-4000-8000-000000000005",
    failedConversation: "91000000-0000-4000-8000-000000000006",
    expiredConversation: "91000000-0000-4000-8000-000000000007",
    otherConversation: "91000000-0000-4000-8000-000000000008",
  };
  const skillUri = "skill://history-probe/status/SKILL.md";
  const tools = [
    {
      name: "history.status",
      description: "Status history probe",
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
      name: "Layanan Riwayat",
      description: "Layanan uji riwayat",
      instructions: "Gunakan tool.",
      digest: "digest-history-1",
      resources: [],
    },
  ];
  let skillId: string;
  let revision: number;

  const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
    runner.manager.query<T[]>(sql, params);

  const emptyGate = JSON.stringify({
    schemaVersion: 1,
    checklist: {
      fieldsComplete: false,
      consentRecorded: false,
      reviewAcknowledged: false,
      confirmationAccepted: false,
    },
    pendingPrompt: null,
    consentId: null,
    confirmationId: null,
    reviewVersion: 0,
    operation: null,
    operationId: null,
    pendingArguments: null,
    validationFingerprint: null,
  });

  async function beginTurn(conversationId: string, expectedVersion: number, key: string) {
    const rows = await q<{ kind: string; turn_id: string }>(
      `select kind, turn_id from public.begin_agent_turn($1::uuid, $2, $3, $4)`,
      [conversationId, expectedVersion, key, "a".repeat(64)],
    );
    expect(rows[0]?.kind).toBe("started");
    return requiredValue(rows[0]).turn_id;
  }

  async function createOffer(input: {
    conversationId: string;
    turnId: string | null;
    activationVersion: number;
    serviceName?: string | undefined;
    ttlSeconds?: number | undefined;
  }) {
    const rows = await q<{
      id: string;
      state: string;
      after_ordinal: number | null;
      connection_name: string | null;
      previous_service_name: string | null;
      turn_id: string | null;
    }>(
      `select * from public.create_agent_service_offer(
         $1::uuid, $2::uuid, $2::uuid, $3::uuid, $4::integer, 'digest-history-1',
         $5::text, 'Instansi Riwayat', 'Ringkasan riwayat', $6::integer,
         $7::integer, $8::uuid
       )`,
      [
        input.conversationId,
        skillId,
        ids.connection,
        revision,
        input.serviceName ?? "Layanan Riwayat",
        input.activationVersion,
        input.ttlSeconds ?? 900,
        input.turnId,
      ],
    );
    return rows[0];
  }

  async function commitTurn(input: {
    conversationId: string;
    turnId: string;
    expectedVersion: number;
    messages: Array<Record<string, unknown>>;
    turnStatus?: "completed" | "unknown" | undefined;
    finalState?: string | undefined;
  }) {
    return q<{ new_version: number; message_ids: string[] }>(
      `select * from public.commit_agent_workflow_boundary_v2(
         $1::uuid, $2::uuid, $3, 'awaiting_confirmation', $4::jsonb, null, $5::jsonb,
         'routing', $6, $7::jsonb, $8::uuid, $9, $10, null, null
       )`,
      [
        input.conversationId,
        input.turnId,
        input.expectedVersion,
        emptyGate,
        JSON.stringify(input.messages),
        input.turnStatus === "unknown" ? "failure" : "success",
        JSON.stringify({ source: "test" }),
        randomUUID(),
        input.turnStatus ?? "completed",
        input.finalState ?? (input.turnStatus === "unknown" ? "failed" : "awaiting_confirmation"),
      ],
    );
  }

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();

    await q(`insert into auth.users (id, email) values ($1, 'history-probe@example.test')`, [
      ids.admin,
    ]);
    await q(
      `insert into public.profiles (id, email, display_name, global_role)
       values ($1, 'history-probe@example.test', 'History Probe', 'platform_admin')`,
      [ids.admin],
    );
    await q(
      `insert into public.institutions (id, name, slug, created_by)
       values ($1, 'Instansi Riwayat', 'history-probe', $2)`,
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
        "history-probe",
        "Koneksi Riwayat",
        "https://history-probe.example.test/mcp",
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
    revision = requiredValue(discovered[0]).replace_mcp_discovery_v2;
    await q(`select public.set_mcp_connection_publication($1::uuid, $2::uuid, true, $3)`, [
      ids.admin,
      ids.connection,
      revision,
    ]);
    const skillRows = await q<{ id: string }>(
      `select id from public.mcp_skills where connection_id = $1 and uri = $2`,
      [ids.connection, skillUri],
    );
    skillId = requiredValue(skillRows[0]).id;

    await q(
      `insert into public.agents (id, name, instructions, created_by)
       values ($1, 'History Agent', 'Bantu warga.', $2)
       on conflict (id) do nothing`,
      [ids.agent, ids.admin],
    );
    for (const [id, binding] of [
      [ids.conversation, "1".repeat(64)],
      [ids.failedConversation, "2".repeat(64)],
      [ids.expiredConversation, "3".repeat(64)],
      [ids.otherConversation, "4".repeat(64)],
    ]) {
      await q(
        `insert into public.agent_conversations
           (id, binding_hash, institution_id, agent_id, public_state, expires_at)
         values ($1, $2, $3, $4, 'active', now() + interval '1 day')`,
        [id, binding, ids.institution, ids.agent],
      );
      await q(
        `insert into public.agent_service_candidates (conversation_id, skill_id, connection_id)
         values ($1::uuid, $2::uuid, $3::uuid)`,
        [id, skillId, ids.connection],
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

  it("binds offers to the creator turn, sets final position after commit, and never shifts later", async () => {
    const turnId = await beginTurn(ids.conversation, 0, "history-turn-1");
    const created = await createOffer({
      conversationId: ids.conversation,
      turnId,
      activationVersion: 0,
    });
    expect(requiredValue(created).after_ordinal).toBe(-1);
    expect(requiredValue(created).turn_id).toBe(turnId);
    expect(requiredValue(created).connection_name).toBe("Koneksi Riwayat");

    const userMessageId = randomUUID();
    const committed = await commitTurn({
      conversationId: ids.conversation,
      turnId,
      expectedVersion: 0,
      messages: [
        {
          id: userMessageId,
          role: "user",
          content: "Saya ingin layanan riwayat.",
          citations: [],
          attachment_ids: [],
          metadata: { source: "citizen" },
        },
      ],
    });
    expect(requiredValue(committed[0]).new_version).toBe(1);
    const afterCommit = await q<{ after_ordinal: number }>(
      `select after_ordinal from public.agent_service_offers where id = $1`,
      [requiredValue(created).id],
    );
    expect(requiredValue(afterCommit[0]).after_ordinal).toBe(0);

    const nextTurnId = await beginTurn(ids.conversation, 1, "history-turn-2");
    await commitTurn({
      conversationId: ids.conversation,
      turnId: nextTurnId,
      expectedVersion: 1,
      messages: [
        {
          id: randomUUID(),
          role: "user",
          content: "Pesan lanjutan saat tawaran tertunda.",
          citations: [],
          attachment_ids: [],
          metadata: { source: "citizen" },
        },
      ],
    });
    const afterNext = await q<{ after_ordinal: number; state: string }>(
      `select after_ordinal, state from public.agent_service_offers where id = $1`,
      [requiredValue(created).id],
    );
    expect(afterNext[0]).toEqual({ after_ordinal: 0, state: "pending" });

    const metadata = await q<{ metadata: Record<string, unknown> }>(
      `select metadata from public.agent_messages where id = $1`,
      [userMessageId],
    );
    expect(requiredValue(metadata[0]).metadata).toEqual({ source: "citizen" });
  });

  it("invalidates a creator turn that fails before commit", async () => {
    const turnId = await beginTurn(ids.failedConversation, 0, "failed-turn-1");
    const created = await createOffer({
      conversationId: ids.failedConversation,
      turnId,
      activationVersion: 0,
    });
    const runningDecision = await q<{ outcome: string }>(
      `select outcome from public.decide_agent_service_offer($1::uuid, $2::uuid, true)`,
      [ids.failedConversation, requiredValue(created).id],
    );
    expect(requiredValue(runningDecision[0]).outcome).toBe("unavailable");
    const stateAfterRunning = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [requiredValue(created).id],
    );
    expect(requiredValue(stateAfterRunning[0]).state).toBe("unavailable");

    const secondTurn = await beginTurn(ids.failedConversation, 0, "failed-turn-2");
    const second = await createOffer({
      conversationId: ids.failedConversation,
      turnId: secondTurn,
      activationVersion: 0,
    });
    if (!second) throw new Error("Missing second");
    await q(`select public.finish_agent_turn_v2($1::uuid, 'failed', 'active', 0, null, $2)`, [
      secondTurn,
      "STREAM_CANCELLED",
    ]);
    const stateAfterFinish = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [second.id],
    );
    expect(requiredValue(stateAfterFinish[0]).state).toBe("unavailable");
    const session = await q<{ active_skill_id: string | null }>(
      `select active_skill_id from public.agent_service_sessions where conversation_id = $1`,
      [ids.failedConversation],
    );
    expect(session[0]?.active_skill_id ?? null).toBeNull();
  });

  it("closes expired offers during reconciliation without inventing a decision time", async () => {
    const turnId = await beginTurn(ids.expiredConversation, 0, "expired-turn-1");
    const created = await createOffer({
      conversationId: ids.expiredConversation,
      turnId,
      activationVersion: 0,
      ttlSeconds: 60,
    });
    if (!created) throw new Error("Missing created");
    await q(
      `update public.agent_service_offers
          set expires_at = now() - interval '2 minutes'
        where id = $1`,
      [created.id],
    );
    await q(`select public.reconcile_agent_service_offers($1::uuid)`, [ids.expiredConversation]);
    const rows = await q<{ state: string; decided_at: string; expires_at: string }>(
      `select state::text as state, decided_at, expires_at
         from public.agent_service_offers where id = $1`,
      [created.id],
    );
    expect(requiredValue(rows[0]).state).toBe("expired");
    expect(new Date(requiredValue(rows[0]).decided_at).getTime()).toBe(
      new Date(requiredValue(rows[0]).expires_at).getTime(),
    );
  });

  it("validates ownership, keeps one decision, and preserves it when the reply turn fails", async () => {
    const creatorTurnId = await beginTurn(ids.otherConversation, 0, "creator-turn-1");
    const offer = await createOffer({
      conversationId: ids.otherConversation,
      turnId: creatorTurnId,
      activationVersion: 0,
      serviceName: "Layanan Keputusan",
    });
    await commitTurn({
      conversationId: ids.otherConversation,
      turnId: creatorTurnId,
      expectedVersion: 0,
      messages: [
        {
          id: randomUUID(),
          role: "user",
          content: "Ajukan layanan keputusan.",
          citations: [],
          attachment_ids: [],
          metadata: { source: "citizen" },
        },
      ],
    });

    const wrongConversation = await q<{ outcome: string }>(
      `select outcome from public.decide_agent_service_offer($1::uuid, $2::uuid, true)`,
      [ids.conversation, requiredValue(offer).id],
    );
    expect(requiredValue(wrongConversation[0]).outcome).toBe("stale");
    const stillPending = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [requiredValue(offer).id],
    );
    expect(requiredValue(stillPending[0]).state).toBe("pending");

    const decisionTurn = await beginTurn(ids.otherConversation, 1, "decision-turn-2");
    const decision = await q<{ outcome: string; activation_version: number }>(
      `select outcome, activation_version
         from public.decide_agent_service_offer($1::uuid, $2::uuid, true)`,
      [ids.otherConversation, requiredValue(offer).id],
    );
    expect(decision[0]).toEqual({ outcome: "accepted", activation_version: 1 });

    await q(`select public.finish_agent_turn_v2($1::uuid, 'failed', 'active', 1, null, $2)`, [
      decisionTurn,
      "OLLAMA_UNAVAILABLE",
    ]);
    const repeated = await q<{ outcome: string }>(
      `select outcome from public.decide_agent_service_offer($1::uuid, $2::uuid, false)`,
      [ids.otherConversation, requiredValue(offer).id],
    );
    expect(requiredValue(repeated[0]).outcome).toBe("stale");
    const stored = await q<{ state: string; decided_at: string | null }>(
      `select state::text as state, decided_at from public.agent_service_offers where id = $1`,
      [requiredValue(offer).id],
    );
    expect(requiredValue(stored[0]).state).toBe("accepted");
    expect(requiredValue(stored[0]).decided_at).not.toBeNull();
    const active = await q<{ active_skill_id: string | null; activation_version: number }>(
      `select active_skill_id, activation_version
         from public.agent_service_sessions where conversation_id = $1`,
      [ids.otherConversation],
    );
    expect(active[0]).toEqual({ active_skill_id: skillId, activation_version: 1 });
  });

  it("marks probe activation failure safely and closes pending offers on publication withdrawal", async () => {
    const turnId = await beginTurn(ids.conversation, 2, "activation-fail-turn");
    const offer = await createOffer({
      conversationId: ids.conversation,
      turnId,
      activationVersion: 0,
      serviceName: "Layanan Gagal",
    });
    if (!offer) throw new Error("Missing offer");
    await commitTurn({
      conversationId: ids.conversation,
      turnId,
      expectedVersion: 2,
      messages: [
        {
          id: randomUUID(),
          role: "user",
          content: "Ajukan layanan gagal.",
          citations: [],
          attachment_ids: [],
          metadata: { source: "citizen" },
        },
      ],
    });
    const closed = await q<{ outcome: string }>(
      `select outcome from public.close_agent_service_offer_unavailable($1::uuid, $2::uuid, 0)`,
      [ids.conversation, offer.id],
    );
    expect(requiredValue(closed[0]).outcome).toBe("unavailable");
    const failed = await q<{ state: string; activation_failed: boolean }>(
      `select state::text as state, activation_failed
         from public.agent_service_offers where id = $1`,
      [offer.id],
    );
    expect(failed[0]).toEqual({ state: "unavailable", activation_failed: true });

    const pubTurnId = await beginTurn(ids.conversation, 3, "publication-turn");
    const pending = await createOffer({
      conversationId: ids.conversation,
      turnId: pubTurnId,
      activationVersion: 0,
      serviceName: "Layanan Publikasi",
    });
    if (!pending) throw new Error("Missing pending");
    await commitTurn({
      conversationId: ids.conversation,
      turnId: pubTurnId,
      expectedVersion: 3,
      messages: [
        {
          id: randomUUID(),
          role: "user",
          content: "Ajukan layanan publikasi.",
          citations: [],
          attachment_ids: [],
          metadata: { source: "citizen" },
        },
      ],
    });
    await q(`select public.set_mcp_connection_publication($1::uuid, $2::uuid, false, $3)`, [
      ids.admin,
      ids.connection,
      revision,
    ]);
    const afterPublication = await q<{ state: string }>(
      `select state::text as state from public.agent_service_offers where id = $1`,
      [pending.id],
    );
    expect(requiredValue(afterPublication[0]).state).toBe("unavailable");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
