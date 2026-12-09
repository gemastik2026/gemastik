import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const controlMigration = () =>
  readFileSync(
    resolve(process.cwd(), "supabase/migrations/20260724120000_lightrag_control_plane.sql"),
    "utf8",
  ).toLowerCase();

const cutoverMigration = () =>
  readFileSync(
    resolve(process.cwd(), "supabase/migrations/20260724190000_lightrag_hard_cutover.sql"),
    "utf8",
  );

describe("LightRAG control-plane migration", () => {
  it("adds opaque mappings and availability-first lifecycle RPCs", () => {
    const sql = controlMigration();
    expect(sql).toContain("create table public.lightrag_document_mappings");
    expect(sql).toContain("create or replace function public.activate_lightrag_revision");
    expect(sql).toContain("create or replace function public.request_lightrag_source_deactivation");
    expect(sql).toContain("create or replace function public.complete_lightrag_document_delete");
    expect(sql).toContain("skip locked");
  });

  it("keeps new public objects closed to browser roles", () => {
    const sql = controlMigration();
    expect(sql).toContain(
      "alter table public.lightrag_document_mappings enable row level security",
    );
    expect(sql).toContain(
      "revoke all on public.lightrag_document_mappings from public, anon, authenticated",
    );
    expect(sql).toContain(
      "grant select, insert, update, delete on public.lightrag_document_mappings to service_role",
    );
    expect(sql).toContain(
      "revoke all on function public.activate_lightrag_revision(uuid, text, uuid[]) from public, anon, authenticated",
    );
  });

  it("does not drop the old vector tables before the cutover gate", () => {
    const sql = controlMigration();
    expect(sql).not.toMatch(
      /drop table\s+(if exists\s+)?public\.(llamaindex_nodes|knowledge_ingestion_batches)/,
    );
  });
});

describe("LightRAG hard cutover migration", () => {
  it("drops the replaced llamaindex and batch objects", () => {
    const sql = cutoverMigration();
    expect(sql).toContain("drop function if exists public.match_documents");
    expect(sql).toContain("drop function if exists public.activate_knowledge_ingestion_batches");
    expect(sql).toContain("drop table public.llamaindex_nodes");
    expect(sql).toContain("drop function if exists public.set_llamaindex_node_batch");
    expect(sql).toContain("drop table public.knowledge_ingestion_batches");
    expect(sql).toContain("drop type public.knowledge_batch_status");
  });

  it("guards with active-mapping and job-drained checks", () => {
    const sql = cutoverMigration();
    expect(sql).toContain("LIGHTRAG_CUTOVER_ACTIVE_MAPPING_GAP");
    expect(sql).toContain("LIGHTRAG_CUTOVER_JOBS_NOT_DRAINED");
  });
});
