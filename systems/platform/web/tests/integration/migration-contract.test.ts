import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adminClient, anonymousClient, integrationEnabled } from "./helpers/supabase";

const dbUrl = process.env.SUPABASE_DB_URL;
function hasPsql() {
  try { execFileSync("psql", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}
const catalogEnabled = integrationEnabled && Boolean(dbUrl) && hasPsql();
const catalogSuite = catalogEnabled ? describe : describe.skip;

function query(sql: string) {
  return execFileSync("psql", [dbUrl!, "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c", sql], {
    encoding: "utf8",
    env: { ...process.env, PGPASSWORD: undefined },
  }).trim().split("\n").filter(Boolean);
}

catalogSuite("confirmed hosted migration catalog", () => {
  it("contains every committed migration in hosted history", () => {
    const expected = fs.readdirSync(path.join(process.cwd(), "supabase/migrations"))
      .filter((file) => file.endsWith(".sql"))
      .map((file) => file.slice(0, 14));
    const applied = new Set(query("select version from supabase_migrations.schema_migrations order by version"));
    expect(expected.filter((version) => !applied.has(version))).toEqual([]);
  });

  it("has extensions, RLS, FK indexes, vector dimension and cosine HNSW index", () => {
    expect(query(`
      with applied as (
        select version from supabase_migrations.schema_migrations
      )
      select '20260724190000' from applied where version = '20260724190000'
    `)).toEqual(["20260724190000"]);
    expect(query("select extname from pg_extension where extname in ('vector','pgcrypto','citext') order by 1")).toEqual(["citext", "pgcrypto", "vector"]);
    expect(query("select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity order by 1")).toEqual([]);
    expect(query(`
      with fk as (
        select conrelid, conname, conkey from pg_constraint where contype='f' and connamespace='public'::regnamespace
      )
      select conrelid::regclass::text || ':' || conname from fk
      where not exists (
        select 1 from pg_index i where i.indrelid=fk.conrelid
        and array(
          select i.indkey[position]
          from generate_series(0, cardinality(fk.conkey) - 1) as position
          order by position
        ) = fk.conkey
      ) order by 1
    `)).toEqual([]);
    expect(query("select atttypmod from pg_attribute where attrelid='public.knowledge_chunks'::regclass and attname='embedding'")).toEqual(["768"]);
    expect(query("select indexname from pg_indexes where schemaname='public' and tablename='knowledge_chunks' and indexdef ilike '%hnsw%' and indexdef ilike '%vector_cosine_ops%'").length).toBeGreaterThan(0);
    expect(query(`
      select table_name from information_schema.tables
      where table_schema='public' and table_name in (
        'agent_conversations',
        'agent_messages','agent_workflow_snapshots','agent_sensitive_values',
        'agent_turns','agent_events','agent_rate_limits'
      ) order by table_name
    `)).toEqual([
      "agent_conversations", "agent_events", "agent_messages", "agent_rate_limits",
      "agent_sensitive_values", "agent_turns", "agent_workflow_snapshots",
    ]);
  });

  it("hard cutover drops the replaced llamaindex and batch objects", () => {
    expect(query(`
      select count(*) from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='match_documents'
    `)).toEqual(["0"]);
    expect(query(`
      select count(*) from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='activate_knowledge_ingestion_batches'
    `)).toEqual(["0"]);
    expect(query(`
      select count(*) from pg_class c
      join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname='llamaindex_nodes'
    `)).toEqual(["0"]);
    expect(query(`
      select count(*) from pg_class c
      join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname='knowledge_ingestion_batches'
    `)).toEqual(["0"]);
    expect(query(`
      select count(*) from pg_type t
      join pg_namespace n on n.oid=t.typnamespace
      where n.nspname='public' and t.typname='knowledge_batch_status'
    `)).toEqual(["0"]);
  });

  it("enforces the workspace singleton agent catalog", () => {
    expect(query(`
      select conname
      from pg_constraint
      where conrelid = 'public.agents'::regclass
        and conname = 'agents_one_per_institution_key'
        and contype = 'u'
    `)).toEqual(["agents_one_per_institution_key"]);

    expect(query(`
      select tgname
      from pg_trigger
      where tgrelid = 'public.institutions'::regclass
        and tgname = 'institutions_create_default_agent'
        and not tgisinternal
    `)).toEqual(["institutions_create_default_agent"]);

    expect(query(`
      select pg_get_constraintdef(oid)
      from pg_constraint
      where conrelid = 'public.agents'::regclass
        and conname = 'agents_name_check'
    `)[0]).toMatch(/between 2 and 160/i);

    expect(query(`
      select institution.id::text
      from public.institutions institution
      left join public.agents agent on agent.institution_id = institution.id
      group by institution.id
      having count(agent.id) <> 1
    `)).toEqual([]);
  });
});

catalogSuite("agent skill package schema", () => {
  it("has all 6 skill-package tables", () => {
    const tables = query(`
      select tablename from pg_tables
      where schemaname='public' and tablename like 'skill_package%'
      order by 1
    `);
    expect(tables).toEqual([
      "skill_package_cleanup_jobs",
      "skill_package_files",
      "skill_package_revisions",
      "skill_package_upload_files",
      "skill_package_uploads",
      "skill_packages",
    ]);
  });

  it("has package columns on skills table", () => {
    const cols = query(`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema='public' and table_name='skills'
        and column_name like 'package%'
      order by 1
    `);
    expect(cols).toEqual([
      "package_id|uuid|YES",
      "package_revision_id|uuid|YES",
      "package_root_checksum|text|YES",
    ]);
  });

  it("has updated skills name check allowing length 1-120", () => {
    const checks = query(`
      select pg_get_constraintdef(oid)
      from pg_constraint
      where conrelid='public.skills'::regclass and conname='skills_name_check'
    `);
    expect(checks.length).toBe(1);
    expect(checks[0]).toMatch(/char_length.*trim.*name.*between.*1.*120/);
  });

  it("enables RLS on all 6 skill-package tables", () => {
    const rls = query(`
      select relname from pg_class c
      join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relkind='r'
        and c.relname like 'skill_package%' and c.relrowsecurity
      order by 1
    `);
    expect(rls).toEqual([
      "skill_package_cleanup_jobs",
      "skill_package_files",
      "skill_package_revisions",
      "skill_package_upload_files",
      "skill_package_uploads",
      "skill_packages",
    ]);
  });

  it("has skill-packages storage bucket", () => {
    const buckets = query(`
      select id from storage.buckets where id = 'skill-packages'
    `);
    expect(buckets).toEqual(["skill-packages"]);
  });

  it("has required RPCs for skill packages", () => {
    const rpcs = query(`
      select proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in (
        'commit_skill_package_revision', 'duplicate_skill_with_package',
        'replace_skill_package_upload_files', 'claim_skill_package_cleanup_jobs',
        'cleanup_expired_skill_package_uploads'
      )
      order by 1
    `);
    expect(rpcs).toContain("cleanup_expired_skill_package_uploads()");
    expect(rpcs).toContain("claim_skill_package_cleanup_jobs(integer)");
    expect(rpcs).toContain("commit_skill_package_revision(uuid, uuid, integer, uuid, uuid, text, text)");
    expect(rpcs).toContain("duplicate_skill_with_package(uuid, uuid, integer, uuid, uuid, text)");
    expect(rpcs).toContain("replace_skill_package_upload_files(uuid, jsonb)");
  });
});

catalogSuite("unified skill lifecycle schema", () => {
  it("has skill_publication_status enum type", () => {
    expect(query(`
      select exists(
        select 1 from pg_type t
        join pg_namespace n on n.oid=t.typnamespace
        where n.nspname='public' and t.typname='skill_publication_status'
      )::text
    `)).toEqual(["true"]);
  });

  it("has lifecycle columns on skills table", () => {
    const cols = query(`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema='public' and table_name='skills'
        and column_name in ('publication_status', 'archived_at', 'lock_version')
      order by column_name
    `);
    expect(cols).toContain("archived_at|timestamp with time zone|YES");
    expect(cols).toContain("lock_version|integer|NO");
    expect(cols).toContain("publication_status|USER-DEFINED|NO");
  });

  it("has lifecycle indexes", () => {
    expect(query(`
      select indexname from pg_indexes
      where schemaname='public' and tablename='skills'
        and indexname in ('skills_institution_lifecycle_idx', 'skills_agent_runtime_idx')
      order by 1
    `)).toEqual(["skills_agent_runtime_idx", "skills_institution_lifecycle_idx"]);
  });

  it("has immutable triggers on package revisions and files", () => {
    const triggers = query(`
      select tgname from pg_trigger
      where tgrelid in ('public.skill_package_revisions'::regclass, 'public.skill_package_files'::regclass)
        and not tgisinternal and tgtype & 2 = 2
      order by tgname
    `);
    expect(triggers).toEqual(["skill_package_files_immutable", "skill_package_revisions_immutable"]);
  });

  it("has new lifecycle RPCs", () => {
    const rpcs = query(`
      select proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in (
        'commit_skill_revision', 'save_live_agent_config', 'set_skill_publication',
        'archive_skill', 'restore_skill', 'hard_delete_skill'
      )
      order by 1
    `);
    expect(rpcs).toContain("archive_skill(uuid,uuid,uuid,integer)");
    expect(rpcs).toContain("commit_skill_revision(uuid,uuid,uuid,uuid,integer,text,text,text,text,jsonb)");
    expect(rpcs).toContain("hard_delete_skill(uuid,uuid,uuid,integer)");
    expect(rpcs).toContain("restore_skill(uuid,uuid,uuid,integer)");
    expect(rpcs).toContain("save_live_agent_config(uuid,uuid,uuid,integer,text,text,text,text,jsonb)");
    expect(rpcs).toContain("set_skill_publication(uuid,uuid,uuid,integer,public.skill_publication_status)");
  });
});

const hostedSuite = integrationEnabled ? describe : describe.skip;
hostedSuite("hosted Storage migration boundary", () => {
  it("blocks anonymous execution of privileged agent RPCs", async () => {
    const client = anonymousClient();
    const missingId = "00000000-0000-4000-8000-000000000001";
    const results = await Promise.all([
      client.rpc("delete_agent_conversation", {
        target_conversation_id: missingId,
        target_binding_hash: "missing",
      }),
      client.rpc("commit_agent_workflow_boundary", {
        p_conversation_id: missingId,
        p_turn_id: missingId,
        p_expected_version: 0,
        p_state: "failed",
        p_workflow_snapshot: {},
        p_workflow_engine_snapshot: {},
        p_messages: [],
        p_event_type: "error",
        p_event_outcome: "failure",
        p_event_metadata: {},
        p_correlation_id: missingId,
      }),
    ]);

    expect(results.map(({ error }) => error?.code)).toEqual([
      "42501",
      "42501",
    ]);
  });

  it("lets the service role access every skill-package table", async () => {
    const tables = [
      "skill_packages",
      "skill_package_revisions",
      "skill_package_files",
      "skill_package_uploads",
      "skill_package_upload_files",
      "skill_package_cleanup_jobs",
    ] as const;
    const results = await Promise.all(
      tables.map(async (table) => ({
        table,
        response: await adminClient().from(table).select("id").limit(1),
      })),
    );

    expect(
      results
        .filter(({ response }) => response.error)
        .map(({ table, response }) => ({
          table,
          code: response.error?.code,
          message: response.error?.message,
        })),
    ).toEqual([]);
  });

  it("keeps knowledge-files private with a 20 MB limit", async () => {
    const response = await adminClient().storage.getBucket("knowledge-files");
    expect(response.error).toBeNull();
    expect(response.data).toMatchObject({ public: false, file_size_limit: 20 * 1024 * 1024 });
  });

  it("keeps skill-packages private with a 50 MB limit", async () => {
    const response = await adminClient().storage.getBucket("skill-packages");
    expect(response.error).toBeNull();
    expect(response.data).toMatchObject({ public: false, file_size_limit: 50 * 1024 * 1024 });
  });
});
