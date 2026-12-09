import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import type { DataSource } from "typeorm";

const url = process.env.DATABASE_URL_TEST;

describe.skipIf(!url)("database schema invariants", () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createDataSource({ url });
    await dataSource.initialize();
  });

  afterAll(async () => {
    await dataSource?.destroy();
  });

  it("contains the atomic RPCs used by the API", async () => {
    const rows = await dataSource.query<Array<{ proname: string }>>(
      `select p.proname
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1::text[])
        order by p.proname`,
      [
        [
          "begin_agent_turn",
          "commit_agent_workflow_boundary_v2",
          "finish_agent_turn_v2",
          "resume_or_create_agent_conversation",
          "claim_attachment_job",
          "complete_attachment_job",
          "claim_knowledge_job",
          "claim_web_scrape_attempt",
          "request_knowledge_publication",
        ],
      ],
    );
    expect(rows.map((row) => row.proname)).toHaveLength(9);
  });

  it("removes invitation functions and the email/recovery tables", async () => {
    const functions = await dataSource.query<Array<{ proname: string }>>(
      `select p.proname
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1::text[])`,
      [
        [
          "create_pending_invitation",
          "accept_invitation",
          "mark_invitation_email_sent",
          "revoke_undelivered_invitation",
        ],
      ],
    );
    expect(functions).toEqual([]);

    const tables = await dataSource.query<Array<{ table_name: string }>>(
      `select table_name
         from information_schema.tables
        where table_schema = 'auth'
          and table_name in ('password_reset_tokens', 'email_outbox')`,
    );
    expect(tables).toEqual([]);

    const tokenColumn = await dataSource.query<Array<{ column_name: string }>>(
      `select column_name
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'invitations'
          and column_name = 'token_hash'`,
    );
    expect(tokenColumn).toEqual([]);
  });

  it("keeps every storage bucket private and enforces binding hash shape", async () => {
    const buckets = await dataSource.query<Array<{ public: boolean }>>(
      `select public from storage.buckets`,
    );
    expect(buckets.every((row) => !row.public)).toBe(true);

    await expect(
      dataSource.query(
        `insert into public.agent_conversations
           (binding_hash, institution_id, agent_id, agent_version_id, expires_at)
         values ('not-a-hash', null, '00000000-0000-4000-8000-000000000001',
                 '00000000-0000-4000-8000-000000000002', now() + interval '1 day')`,
      ),
    ).rejects.toBeTruthy();
  });
});
