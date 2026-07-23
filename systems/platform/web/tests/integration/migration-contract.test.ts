import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";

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
        'knowledge_ingestion_batches','llamaindex_nodes','agent_conversations',
        'agent_messages','agent_workflow_snapshots','agent_sensitive_values',
        'agent_turns','agent_events','agent_rate_limits'
      ) order by table_name
    `)).toEqual([
      "agent_conversations", "agent_events", "agent_messages", "agent_rate_limits",
      "agent_sensitive_values", "agent_turns", "agent_workflow_snapshots",
      "knowledge_ingestion_batches", "llamaindex_nodes",
    ]);
    expect(query(
      "select atttypmod from pg_attribute where attrelid='public.llamaindex_nodes'::regclass and attname='embedding'",
    )).toEqual(["768"]);
    expect(query(
      "select proacl::text from pg_proc where oid='public.match_documents(vector,integer,jsonb)'::regprocedure",
    ).join(",")).not.toContain("anon");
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

const hostedSuite = integrationEnabled ? describe : describe.skip;
hostedSuite("hosted Storage migration boundary", () => {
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
