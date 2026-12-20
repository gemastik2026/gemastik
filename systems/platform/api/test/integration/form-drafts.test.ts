import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import type { DataSource, QueryRunner } from "typeorm";
import { maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];

describe.skipIf(!url)("interactive form draft invariants", () => {
  let dataSource: DataSource;
  let runner: QueryRunner;
  const suffix = randomUUID().slice(0, 8);
  let conversationId: string;
  let otherConversationId: string;
  let binding: string;
  let otherBinding: string;
  let skillId: string;
  let draftId: string;

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await runner.connect();

    const agents = await q<Array<{ id: string }>>(
      `select id from public.agents order by created_at limit 1`,
    );
    const agentId = agents[0]?.id;
    if (!agentId) throw new Error("Synthetic form tests need an agent row");
    const skills = await q<Array<{ id: string }>>(
      `select id from public.mcp_skills order by name limit 1`,
    );
    if (!skills[0]) throw new Error("Synthetic form tests need an MCP skill row");
    skillId = skills[0].id;
    binding = createHash("sha256").update(`form-owner-${suffix}`).digest("hex");
    otherBinding = createHash("sha256").update(`form-other-${suffix}`).digest("hex");

    const rows = await q<Array<{ id: string }>>(
      `insert into public.agent_conversations
         (binding_hash, agent_id, public_state, expires_at)
       values ($1, $2, 'active', now() + interval '1 day'),
              ($3, $2, 'active', now() + interval '1 day')
       returning id`,
      [binding, agentId, otherBinding],
    );
    conversationId = requiredValue(rows[0]).id;
    otherConversationId = requiredValue(rows[1]).id;

    for (const id of [conversationId, otherConversationId]) {
      await q(
        `insert into public.agent_service_sessions (
           conversation_id, active_skill_id, active_revision_id, active_connection_id,
           active_skill_name, active_institution_name, active_skill_revision,
           active_digest, activation_version
         ) values ($1, $2, $2, null, 'Permohonan informasi', 'PPID', 1, null, 1)`,
        [id, skillId],
      );
    }
  });

  afterAll(async () => {
    const activeRunner = maybeValue(runner);
    const source = maybeValue(dataSource);
    if (activeRunner && conversationId && otherConversationId) {
      await activeRunner
        .query(`delete from public.agent_attachments where conversation_id = any($1::uuid[])`, [
          [conversationId, otherConversationId],
        ])
        .catch(() => undefined);
      await activeRunner
        .query(`delete from public.agent_conversations where id = any($1::uuid[])`, [
          [conversationId, otherConversationId],
        ])
        .catch(() => undefined);
    }
    await activeRunner?.release();
    await source?.destroy();
  });

  function q<T = unknown>(sql: string, params?: unknown[]): Promise<T> {
    return runner.manager.query<T>(sql, params);
  }

  function definition() {
    return JSON.stringify({
      operation: "ppid.create_information_request",
      fields: [
        { path: "nama_lengkap", label: "Nama lengkap" },
        { path: "tujuan_penggunaan", label: "Tujuan penggunaan" },
      ],
    });
  }

  async function open(owner = conversationId, hash = binding) {
    const rows = await q<Array<{ id: string; revision: number; status: string }>>(
      `select * from public.open_agent_form_draft(
         $1::uuid, $2::text, $3::jsonb, '{}'::jsonb, 'ppid.create_information_request', 3600
       )`,
      [owner, hash, definition()],
    );
    return rows[0];
  }

  async function save(input: {
    baseRevision: number;
    changeKey: string;
    changeHash?: string | undefined;
    changes: Array<{ fieldKey: string; value: unknown }>;
    documents?: Array<{ fieldKey: string; attachmentId: string | null }> | undefined;
    owner?: string | undefined;
    hash?: string | undefined;
  }) {
    const rows = await q<Array<{ id: string; revision: number }>>(
      `select * from public.save_agent_form_draft(
         $1::uuid, $2::text, $3::integer, $4::text, $5::text, $6::jsonb, $7::jsonb
       )`,
      [
        draftId,
        input.hash ?? binding,
        input.baseRevision,
        input.changeKey,
        input.changeHash ?? `hash-${input.changeKey}`,
        JSON.stringify(input.changes),
        JSON.stringify(input.documents ?? []),
      ],
    );
    return rows[0];
  }

  it("opens one active draft per service and reuses it", async () => {
    const first = await open();
    if (!first) throw new Error("Missing first");
    draftId = first.id;
    expect(first.revision).toBe(1);
    expect(first.status).toBe("active");
    const second = await open();
    if (!second) throw new Error("Missing second");
    expect(second.id).toBe(first.id);
    expect(second.revision).toBe(1);
  });

  it("saves one column and replays an identical request once", async () => {
    const saved = await save({
      baseRevision: 1,
      changeKey: "change-1",
      changes: [{ fieldKey: "nama_lengkap", value: "Budi Santoso" }],
    });
    expect(requiredValue(saved).revision).toBe(2);
    const fields = await q<Array<{ field_key: string; value: unknown }>>(
      `select field_key, value from public.agent_form_draft_fields where draft_id = $1`,
      [draftId],
    );
    expect(fields).toEqual([{ field_key: "nama_lengkap", value: "Budi Santoso" }]);

    const replay = await save({
      baseRevision: 1,
      changeKey: "change-1",
      changes: [{ fieldKey: "nama_lengkap", value: "Budi Santoso" }],
    });
    if (!replay) throw new Error("Missing replay");
    expect(replay.revision).toBe(2);
    const count = await q<Array<{ count: string }>>(
      `select count(*)::text from public.agent_form_draft_fields where draft_id = $1`,
      [draftId],
    );
    expect(count[0]?.count).toBe("1");
  });

  it("rejects a save from a stale tab instead of overwriting it", async () => {
    await expect(
      save({
        baseRevision: 1,
        changeKey: "stale-tab",
        changes: [{ fieldKey: "tujuan_penggunaan", value: "Skripsi" }],
      }),
    ).rejects.toThrow(/FORM_DRAFT_REVISION_CONFLICT/);

    const saved = await save({
      baseRevision: 2,
      changeKey: "fresh-tab",
      changes: [{ fieldKey: "tujuan_penggunaan", value: "Skripsi" }],
    });
    expect(requiredValue(saved).revision).toBe(3);
  });

  it("does not expose a draft to another conversation owner", async () => {
    await expect(open(otherConversationId, binding)).rejects.toThrow(/FORM_DRAFT_NOT_FOUND/);
    await expect(
      save({
        baseRevision: 3,
        changeKey: "other-owner",
        changes: [{ fieldKey: "nama_lengkap", value: "Mallory" }],
        owner: otherConversationId,
        hash: otherBinding,
      }),
    ).rejects.toThrow(/FORM_DRAFT_NOT_FOUND/);
  });

  it("binds a requirement document to its field and replaces it atomically", async () => {
    async function attachment(owner: string) {
      const id = randomUUID();
      await q(
        `insert into public.agent_attachments (
           id, conversation_id, display_name, declared_mime, detected_mime,
           byte_size, checksum, state, object_ref, object_iv,
           object_authentication_tag, expires_at, upload_purpose, form_field_key
         ) values ($1, $2, 'ktp.pdf', 'application/pdf', 'application/pdf', 10, $3,
                   'ready', $4, $5, $6, now() + interval '1 day', 'form_requirement', 'ktp')`,
        [
          id,
          owner,
          createHash("sha256").update(id).digest("hex"),
          `encrypted/${owner}/${id}`,
          "00".repeat(12),
          "00".repeat(16),
        ],
      );
      return id;
    }

    const firstDocument = await attachment(conversationId);
    const saved = await save({
      baseRevision: 3,
      changeKey: "doc-1",
      changes: [],
      documents: [{ fieldKey: "ktp", attachmentId: firstDocument }],
    });
    if (!saved) throw new Error("Missing saved");
    expect(saved.revision).toBe(4);

    const replacedDocument = await attachment(conversationId);
    await save({
      baseRevision: 4,
      changeKey: "doc-2",
      changes: [],
      documents: [{ fieldKey: "ktp", attachmentId: replacedDocument }],
    });
    const documents = await q<Array<{ attachment_id: string }>>(
      `select attachment_id from public.agent_form_draft_documents where draft_id = $1`,
      [draftId],
    );
    expect(documents).toEqual([{ attachment_id: replacedDocument }]);

    const foreignDocument = await attachment(otherConversationId);
    await expect(
      save({
        baseRevision: 5,
        changeKey: "doc-foreign",
        changes: [],
        documents: [{ fieldKey: "ktp", attachmentId: foreignDocument }],
      }),
    ).rejects.toThrow(/FORM_DOCUMENT_NOT_READY/);
  });

  it("invalidates a pending review whenever a column changes", async () => {
    const operations = await q<Array<{ id: string }>>(
      `insert into public.agent_operations (
         conversation_id, operation, state, payload, attachments, validation,
         validation_fingerprint, review_checksum, consent_id, consent_accepted_at,
         confirmation_id, skill_id, skill_revision_id, activation_version
       ) values (
         $1, 'ppid.create_information_request', 'awaiting_review', '{}'::jsonb, '[]'::jsonb,
         '{}'::jsonb, $2, $2, gen_random_uuid(), now(), gen_random_uuid(), $3, $3, 1
       ) returning id`,
      [conversationId, "f".repeat(64), skillId],
    );
    const operationId = requiredValue(operations[0]).id;
    await q(`update public.agent_form_drafts set operation_id = $2 where id = $1`, [
      draftId,
      operationId,
    ]);
    await save({
      baseRevision: 5,
      changeKey: "invalidate",
      changes: [{ fieldKey: "tujuan_penggunaan", value: "Skripsi teknik sipil" }],
    });
    const rows = await q<
      Array<{ state: string; consent_id: string | null; confirmation_id: string | null }>
    >(`select state, consent_id, confirmation_id from public.agent_operations where id = $1`, [
      operationId,
    ]);
    expect(rows[0]).toMatchObject({
      state: "drafting",
      consent_id: null,
      confirmation_id: null,
    });
  });

  it("closes the draft and freezes writes when the service ends", async () => {
    await q(
      `update public.agent_service_sessions
          set active_skill_id = null,
              active_revision_id = null,
              activation_version = activation_version + 1
        where conversation_id = $1`,
      [conversationId],
    );
    const rows = await q<Array<{ status: string }>>(
      `select status from public.agent_form_drafts where id = $1`,
      [draftId],
    );
    expect(rows[0]?.status).toBe("closed");
    await expect(
      save({
        baseRevision: 6,
        changeKey: "after-end",
        changes: [{ fieldKey: "nama_lengkap", value: "Budi" }],
      }),
    ).rejects.toThrow(/FORM_DRAFT_CLOSED/);
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
