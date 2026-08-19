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

  it("installs the UUID owner-scoped Knowledge Space boundary", () => {
    expect(query("select owner_scope || '|' || (institution_id is null)::text from public.knowledge_spaces")).toEqual(["platform|true"]);
    expect(query(`
      select table_name from information_schema.columns
      where table_schema = 'public'
        and table_name in ('knowledge_sources','knowledge_source_revisions','knowledge_jobs','web_scrape_jobs','web_scrape_runs','web_scrape_item_revisions')
        and column_name = 'institution_id'
    `)).toEqual([]);
    expect(query(`
      select table_name from information_schema.columns
      where table_schema = 'public'
        and table_name in ('knowledge_sources','knowledge_source_revisions','knowledge_jobs','web_scrape_jobs','web_scrape_runs','web_scrape_item_revisions')
        and column_name = 'knowledge_space_id'
      group by table_name order by table_name
    `)).toEqual([
      "knowledge_jobs", "knowledge_source_revisions", "knowledge_sources",
      "web_scrape_item_revisions", "web_scrape_jobs", "web_scrape_runs",
    ]);
    expect(query(`
      select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname in ('save_knowledge_source_revision','create_web_scrape_job','deactivate_knowledge_source')
        and pg_get_function_arguments(p.oid) ilike '%target_institution_id%'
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
    expect(rpcs).toContain("save_live_agent_config(uuid,uuid,uuid,integer,text,text,text,text)");
    expect(rpcs).toContain("set_skill_publication(uuid,uuid,uuid,integer,public.skill_publication_status)");
  });
});

catalogSuite("agents SDK cutover catalog", () => {
  it("replaces workflow_snapshot/engine with gate_state jsonb and run_state text", () => {
    const cols = query(`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema='public' and table_name='agent_workflow_snapshots'
      order by column_name
    `);
    expect(cols).toContain("gate_state|jsonb|NO");
    expect(cols).toContain("run_state|text|YES");
    expect(cols).toContain("skill_state|jsonb|NO");
    expect(cols).not.toContain(expect.stringMatching(/^workflow_snapshot\|/));
    expect(cols).not.toContain(expect.stringMatching(/^workflow_engine_snapshot\|/));
  });

  it("drops agent_sensitive_values table", () => {
    expect(query(`
      select count(*) from information_schema.tables
      where table_schema='public' and table_name='agent_sensitive_values'
    `)).toEqual(["0"]);
  });

  it("public_state check rejects removed states like 'routing'", () => {
    const result = query(`
      select 1 from information_schema.check_constraints cc
      join information_schema.constraint_column_usage ccu
        on cc.constraint_name = ccu.constraint_name
        and cc.constraint_schema = ccu.constraint_schema
      where ccu.table_schema='public' and ccu.table_name='agent_conversations'
        and cc.check_clause not like '%routing%'
    `);
    expect(result.length).toBeGreaterThan(0);
  });

  it("revokes citizen data table access from anon/authenticated", () => {
    const tables = ["agent_messages", "agent_attachments", "agent_workflow_snapshots"];
    for (const table of tables) {
      const grants = query(`
        select privilege_type from information_schema.role_table_grants
        where table_schema='public' and table_name='${table}'
          and grantee in ('anon', 'authenticated')
      `);
      expect(grants).toEqual([]);
    }
  });

  it("commit_agent_workflow_boundary has the new SDK signature", () => {
    const rows = query(`
      select pronargs, proargnames::text
      from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='commit_agent_workflow_boundary'
    `);
    expect(rows.length).toBe(1);
    const cols = rows[0].split("|");
    expect(cols[0]).toBe("12");
    expect(cols[1]).toContain("p_gate_state");
    expect(cols[1]).toContain("p_skill_state");
    expect(cols[1]).toContain("p_run_state");
    expect(cols[1]).not.toContain("p_workflow_snapshot");
    expect(cols[1]).not.toContain("p_workflow_engine_snapshot");
  });

  it("no institution admin policies grant access to citizen message data", () => {
    const policies = query(`
      select policyname from pg_policies
      where schemaname='public' and tablename in ('agent_messages','agent_attachments','agent_workflow_snapshots')
      order by 1
    `);
    expect(policies).toEqual([]);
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
        p_gate_state: {},
        p_run_state: null,
        p_skill_state: { schemaVersion: 1, activations: [] },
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

catalogSuite("platform central skills and MCP scope schema", () => {
  it("adds owner_scope column to mcp_connections", () => {
    const cols = query(`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema='public' and table_name='mcp_connections'
        and column_name = 'owner_scope'
    `);
    expect(cols).toEqual(["owner_scope|USER-DEFINED|NO"]);
  });

  it("makes mcp_connections.institution_id nullable", () => {
    const cols = query(`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema='public' and table_name='mcp_connections'
        and column_name = 'institution_id'
    `);
    expect(cols).toEqual(["institution_id|uuid|YES"]);
  });

  it("adds qualified_name to mcp_tools and removes institution_id", () => {
    const cols = query(`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_schema='public' and table_name='mcp_tools'
        and column_name in ('qualified_name', 'institution_id')
      order by column_name
    `);
    expect(cols).toEqual(["qualified_name|text|NO"]);
  });

  it("has ownership shape check constraint on mcp_connections", () => {
    const checks = query(`
      select pg_get_constraintdef(oid)
      from pg_constraint
      where conrelid='public.mcp_connections'::regclass
        and conname='mcp_connections_owner_shape_check'
    `);
    expect(checks.length).toBe(1);
    expect(checks[0]).toMatch(/platform.*institution_id is null/);
    expect(checks[0]).toMatch(/institution.*institution_id is not null/);
  });

  it("has unique partial indexes for qualified names and connection names", () => {
    const indexes = query(`
      select indexname from pg_indexes
      where schemaname='public' and tablename='mcp_tools'
        and indexname='mcp_tools_active_qualified_name_key'
    `);
    expect(indexes.length).toBe(1);

    const connIndexes = query(`
      select indexname from pg_indexes
      where schemaname='public' and tablename='mcp_connections'
        and indexname in ('mcp_connections_platform_name_key', 'mcp_connections_institution_name_key')
      order by 1
    `);
    expect(connIndexes).toEqual([
      "mcp_connections_institution_name_key",
      "mcp_connections_platform_name_key",
    ]);
  });

  it("has immutable connection_id trigger on mcp_tools", () => {
    const triggers = query(`
      select tgname from pg_trigger
      where tgrelid='public.mcp_tools'::regclass and tgname='mcp_tools_connection_immutable'
        and not tgisinternal and tgtype & 2 = 2
    `);
    expect(triggers).toEqual(["mcp_tools_connection_immutable"]);
  });

  it("has private.assert_resource_admin function", () => {
    const funcs = query(`
      select proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='private' and p.proname='assert_resource_admin'
    `);
    expect(funcs).toContain("assert_resource_admin(uuid,public.skill_owner_scope,uuid)");
  });

  it("has scope-aware Skill lifecycle RPCs", () => {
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
    expect(rpcs).toContain("archive_skill(uuid,uuid,integer)");
    expect(rpcs).toContain("commit_skill_revision(uuid,text,uuid,text,uuid,uuid,integer,text,text,text,text,text,jsonb,text,text,jsonb,text)");
    expect(rpcs).toContain("hard_delete_skill(uuid,uuid,integer)");
    expect(rpcs).toContain("restore_skill(uuid,uuid,integer)");
    expect(rpcs).toContain("save_live_agent_config(uuid,uuid,integer,text,text,text,text)");
    expect(rpcs).toContain("set_skill_publication(uuid,uuid,integer,public.skill_publication_status)");
  });

  it("has MCP lifecycle RPCs with scope authorization", () => {
    const rpcs = query(`
      select proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in (
        'create_mcp_connection', 'update_mcp_connection', 'delete_mcp_connection',
        'replace_mcp_discovery', 'set_mcp_tool_active', 'record_mcp_health'
      )
      order by 1
    `);
    expect(rpcs).toContain("create_mcp_connection(uuid,text,uuid,text,text,text,boolean,public.mcp_auth_type,bytea,bytea,bytea)");
    expect(rpcs).toContain("delete_mcp_connection(uuid,uuid)");
    expect(rpcs).toContain("record_mcp_health(uuid,uuid,public.connection_status,jsonb)");
    expect(rpcs).toContain("replace_mcp_discovery(uuid,uuid,jsonb,jsonb)");
    expect(rpcs).toContain("set_mcp_tool_active(uuid,uuid,uuid,boolean)");
    expect(rpcs).toContain("update_mcp_connection(uuid,uuid,text,text,boolean,public.mcp_auth_type,boolean,bytea,bytea,bytea)");
  });

  it("has RLS policies on mcp_connections and mcp_tools", () => {
    const policies = query(`
      select policyname from pg_policies
      where schemaname='public' and tablename in ('mcp_connections', 'mcp_tools')
        and policyname in (
          'mcp_connections_platform_select', 'mcp_connections_institution_select',
          'mcp_tools_platform_select', 'mcp_tools_institution_select'
        )
      order by 1
    `);
    expect(policies).toEqual([
      "mcp_connections_institution_select",
      "mcp_connections_platform_select",
      "mcp_tools_institution_select",
      "mcp_tools_platform_select",
    ]);
  });

  it("reserves 'platform' from institution slugs", () => {
    const checks = query(`
      select pg_get_constraintdef(oid)
      from pg_constraint
      where conrelid='public.institutions'::regclass
        and conname='institutions_slug_platform_reserved'
    `);
    expect(checks.length).toBe(1);
    expect(checks[0]).toMatch(/slug.*platform/);
  });
});

catalogSuite("management Sandbox clean cut", () => {
  it("removes Sandbox tables, enum types, and the legacy publication RPC", () => {
    expect(query(`
      select table_name from information_schema.tables
      where table_schema = 'public'
        and table_name in ('agent_test_scenarios', 'sandbox_runs')
      order by table_name
    `)).toEqual([]);
    expect(query(`
      select typname from pg_type t
      join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = 'public' and t.typname in ('run_status', 'run_target')
      order by typname
    `)).toEqual([]);
    expect(query(`
      select count(*) from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'publish_agent_revision'
    `)).toEqual(["0"]);
  });

  it("keeps all active Agent-save overloads free of scenario arguments", () => {
    expect(query(`
      select proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'save_live_agent_config'
        and pg_get_function_identity_arguments(p.oid) ilike '%jsonb%'
    `)).toEqual([]);
  });
});

catalogSuite("skill creator system workflow catalog", () => {
  it("adds a nullable system_role identity to skills", () => {
    expect(query(`
      select column_name || '|' || is_nullable
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'skills'
        and column_name = 'system_role'
    `)).toEqual(["system_role|YES"]);
  });

  it("has the partial unique system_role index", () => {
    expect(query(`
      select indexname from pg_indexes
      where schemaname='public' and tablename='skills'
        and indexname = 'skills_system_role_key'
    `)).toEqual(["skills_system_role_key"]);
  });

  it("has system_role value and platform ownership check constraints", () => {
    const checks = query(`
      select conname from pg_constraint
      where conrelid='public.skills'::regclass
        and conname in ('skills_system_role_value_check', 'skills_system_role_owner_check')
      order by 1
    `);
    expect(checks).toEqual([
      "skills_system_role_owner_check",
      "skills_system_role_value_check",
    ]);
    const valueCheck = query(`
      select pg_get_constraintdef(oid)
      from pg_constraint
      where conrelid='public.skills'::regclass
        and conname='skills_system_role_value_check'
    `);
    expect(valueCheck[0]).toMatch(/skill_creator_workflow/);
  });

  it("seeds exactly one published non-archived platform workflow once a platform admin exists", () => {
    expect(query(`
      select (
        not exists (
          select 1 from public.profiles
          where global_role = 'platform_admin' and disabled_at is null
        )
        or (
          select count(*) from public.skills
          where system_role = 'skill_creator_workflow'
            and publication_status = 'published'
            and archived_at is null
            and owner_scope = 'platform'
            and institution_id is null
        ) = 1
      )::text
    `)).toEqual(["true"]);
  });

  it("installs the idempotent seed function and profiles trigger", () => {
    const funcs = query(`
      select proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='private'
        and p.proname in ('seed_skill_creator_workflow', 'seed_skill_creator_workflow_after_profile')
      order by 1
    `);
    expect(funcs).toEqual([
      "seed_skill_creator_workflow()",
      "seed_skill_creator_workflow_after_profile()",
    ]);
    expect(query(`
      select tgname
      from pg_trigger
      where tgrelid='public.profiles'::regclass
        and tgname='profiles_seed_skill_creator_workflow'
        and not tgisinternal
    `)).toEqual(["profiles_seed_skill_creator_workflow"]);
  });
});
