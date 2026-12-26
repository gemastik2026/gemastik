import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import type { DataSource } from "typeorm";
import { maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];

describe.skipIf(!url)("database schema invariants", () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
  });

  afterAll(async () => {
    const source = maybeValue(dataSource);
    await source?.destroy();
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

  it("supports versioned Markdown drafts for scrape results", async () => {
    const constraints = await dataSource.query<Array<{ definition: string }>>(
      `select pg_get_constraintdef(c.oid) as definition
         from pg_constraint c
         join pg_class t on t.oid = c.conrelid
        where t.relname = 'web_scrape_result_artifacts'
          and c.conname = 'web_scrape_result_artifacts_format_check'`,
    );
    expect(constraints[0]?.definition).toContain("'draft'");

    const functions = await dataSource.query<Array<{ proname: string; definition: string }>>(
      `select p.proname, pg_get_functiondef(p.oid) as definition
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1::text[])`,
      [
        [
          "save_web_scrape_markdown_draft",
          "claim_web_scrape_index_result",
          "complete_web_scrape_result_index",
          "request_web_scrape_review",
        ],
      ],
    );
    expect(functions.map((row) => row.proname).sort()).toEqual([
      "claim_web_scrape_index_result",
      "complete_web_scrape_result_index",
      "request_web_scrape_review",
      "save_web_scrape_markdown_draft",
    ]);
    const byName = new Map(functions.map((row) => [row.proname, row.definition]));
    expect(byName.get("claim_web_scrape_index_result")).toContain("'draft'");
    expect(byName.get("complete_web_scrape_result_index")).toContain("'draft'");
    expect(byName.get("request_web_scrape_review")).toContain("expected_checksum");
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

  it("keeps service skill activation, offers, and tool grants", async () => {
    const tables = await dataSource.query<Array<{ table_name: string }>>(
      `select table_name
         from information_schema.tables
        where table_schema = 'public'
          and table_name = any($1::text[])
        order by table_name`,
      [["agent_service_sessions", "agent_service_offers", "skill_tool_permissions"]],
    );
    expect(tables.map((row) => row.table_name)).toEqual([
      "agent_service_offers",
      "agent_service_sessions",
      "skill_tool_permissions",
    ]);

    const functions = await dataSource.query<Array<{ proname: string }>>(
      `select p.proname
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1::text[])
        order by p.proname`,
      [["create_agent_service_offer", "decide_agent_service_offer", "end_agent_service"]],
    );
    expect(functions.map((row) => row.proname)).toEqual([
      "create_agent_service_offer",
      "decide_agent_service_offer",
      "end_agent_service",
    ]);

    const operationsColumns = await dataSource.query<Array<{ column_name: string }>>(
      `select column_name
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'agent_operations'
          and column_name = any($1::text[])
        order by column_name`,
      [["skill_id", "skill_revision_id", "activation_version"]],
    );
    expect(operationsColumns.map((row) => row.column_name)).toEqual([
      "activation_version",
      "skill_id",
      "skill_revision_id",
    ]);
  });

  it("keeps service offers on the current MCP discovery revision", async () => {
    const rows = await dataSource.query<Array<{ proname: string; definition: string }>>(
      `select p.proname, pg_get_functiondef(p.oid) as definition
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = any($1::text[])`,
      [
        [
          "decide_agent_service_offer",
          "create_agent_service_offer",
          "agent_service_offer_activation_available",
        ],
      ],
    );
    const byName = new Map(rows.map((row) => [row.proname, row.definition]));
    expect(byName.get("decide_agent_service_offer")).toContain(
      "public.agent_service_offer_activation_available(v_offer.id)",
    );
    for (const name of ["agent_service_offer_activation_available", "create_agent_service_offer"]) {
      expect(byName.get(name), name).toContain("mcp_skills");
      expect(byName.get(name), name).not.toContain("public.skills");
      expect(byName.get(name), name).toContain("published_revision");
    }
  });

  it("keeps every storage bucket private and enforces binding hash shape", async () => {
    const buckets = await dataSource.query<Array<{ public: boolean }>>(
      `select public from storage.buckets`,
    );
    expect(buckets.every((row) => !row.public)).toBe(true);

    const error = await dataSource
      .query(
        `insert into public.agent_conversations
           (binding_hash, institution_id, agent_id, agent_version_id, public_state, expires_at)
         values ('not-a-hash', null, '00000000-0000-4000-8000-000000000001',
                 '00000000-0000-4000-8000-000000000002', 'active', now() + interval '1 day')`,
      )
      .then(
        () => null,
        (caught: unknown) => caught,
      );

    expect(error).toMatchObject({
      code: "23514",
      constraint: "agent_conversations_binding_hash_check",
    });
  });
});
