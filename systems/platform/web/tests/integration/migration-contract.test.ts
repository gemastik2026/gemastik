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

const hostedSuite = integrationEnabled ? describe : describe.skip;
hostedSuite("hosted Storage migration boundary", () => {
  it("keeps knowledge-files private with a 20 MB limit", async () => {
    const response = await adminClient().storage.getBucket("knowledge-files");
    expect(response.error).toBeNull();
    expect(response.data).toMatchObject({ public: false, file_size_limit: 20 * 1024 * 1024 });
  });
});
