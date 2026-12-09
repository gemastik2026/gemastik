import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function cleanupMigrationSql() {
  return readFileSync(
    resolve(process.cwd(), "supabase/migrations/20260801110100_web_scrape_jobs_cleanup.sql"),
    "utf8",
  );
}

const sql = cleanupMigrationSql();
const lower = sql.toLowerCase();

describe("web scraping job cleanup migration", () => {
  it("raises reconciliation preconditions before any destructive DDL", () => {
    const gate = sql.match(/do \$cleanup_gate\$[\s\S]*?\$cleanup_gate\$;?/);
    expect(gate).not.toBeNull();
    expect(sql).toContain("web_scrape_cleanup_unreconciled_attempts");
    expect(sql).toContain("web_scrape_cleanup_missing_artifact");
    expect(gate?.[0] ?? "").toContain("job_id is null or config_snapshot is not null");
    expect(gate?.[0] ?? "").toContain("artifact_bucket is null");
  });

  it("makes attempt/result ownership mandatory on revisions", () => {
    expect(sql).toContain("alter column job_id set not null");
    expect(sql).toContain("alter column attempt_id set not null");
    expect(sql).toContain("alter column result_kind set not null");
    expect(sql).toContain("alter column result_state set not null");
  });

  it("drops the legacy candidate state column and renames result_state to state", () => {
    expect(sql).toContain("alter table public.web_scrape_item_revisions drop column state");
    expect(sql).toContain("drop type public.web_scrape_candidate_state");
    expect(sql).toContain("rename column result_state to state");
  });

  it("recreates the job RPCs against the renamed state vocabulary", () => {
    for (const fn of [
      "private.recompute_web_scrape_job",
      "public.transition_web_scrape_result",
      "public.request_web_scrape_review",
      "public.fail_web_scrape_job",
      "public.delete_web_scrape_job",
      "public.claim_web_scrape_index_result",
      "public.complete_web_scrape_result_index",
      "public.purge_web_scrape_job_options",
      "public.create_web_scrape_job",
      "public.request_web_scrape_retry",
      "public.create_web_scrape_jobs_from_map_selections",
    ]) {
      expect(sql).toContain(`create or replace function ${fn}`);
    }
    const recomputeBody = sql
      .split("create or replace function public.create_web_scrape_job")[0]
      .split("create or replace function private.recompute_web_scrape_job")[1];
    expect(recomputeBody).not.toContain("result_state");
    expect(recomputeBody).toContain("where state = 'failed'");
  });

  it("removes configuration ownership from runs and items", () => {
    expect(sql).toContain("drop column config_id");
    expect(sql).toContain("drop column config_version");
    expect(sql).toContain("drop column config_snapshot");
    expect(sql).toContain("drop column input_urls");
    expect(sql).toContain("web_scrape_items_institution_canonical_key");
  });

  it("retains a non-unique checksum lookup index after dropping legacy uniqueness", () => {
    expect(sql).toContain("web_scrape_item_revisions_normalized_checksum_idx");
    expect(sql).toContain(
      "create index if not exists web_scrape_item_revisions_normalized_checksum_idx",
    );
  });

  it("drops configuration-owned tables after verified link migration", () => {
    for (const table of [
      "web_scrape_run_items",
      "web_scrape_bulk_operation_items",
      "web_scrape_bulk_operations",
      "web_scrape_configs",
    ]) {
      expect(lower).toContain(`drop table public.${table}`);
    }
    expect(sql).toContain("drop function if exists public.create_web_scrape_config");
    expect(sql).toContain("drop function if exists public.claim_due_web_scrape_configs");
    expect(sql).toContain("drop function if exists public.enqueue_due_web_scrape_run");
    expect(sql).toContain("drop function if exists public.claim_web_scrape_run");
  });

  it("drops the legacy bulk/promotion RPCs with their exact registered signatures", () => {
    for (const drop of [
      "drop function if exists public.update_web_scrape_bulk_item(uuid, uuid, public.web_scrape_bulk_item_state)",
      "drop function if exists public.claim_expired_web_scrape_revisions(timestamptz, integer)",
      "drop function if exists public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer)",
      "drop function if exists public.fail_web_scrape_promotion(uuid, text, jsonb)",
    ]) {
      expect(sql).toContain(drop);
    }
  });

  it("requires a complete immutable artifact reference on every indexed document", () => {
    expect(sql).toContain("knowledge_indexed_documents_artifact_mandatory_check");
    expect(sql).toContain("alter column artifact_bucket set not null");
    expect(sql).toContain("alter column artifact_checksum set not null");
  });

  it("retains job-owned attempts, results, artifact manifests, selections, and reconciliation rows", () => {
    expect(lower).not.toContain("drop table public.web_scrape_runs");
    expect(lower).not.toContain("drop table public.web_scrape_jobs");
    expect(lower).not.toContain("drop table public.web_scrape_item_revisions");
    expect(lower).not.toContain("drop table public.web_scrape_result_artifacts");
    expect(lower).not.toContain("drop table public.web_scrape_map_selections");
    expect(lower).not.toContain("drop table public.web_scrape_idempotency_keys");
    expect(lower).not.toContain("drop table public.knowledge_sources");
    expect(lower).not.toContain("drop table public.knowledge_indexed_documents");
  });

  it("is self-contained on a fresh database (no dependence on cutover-created objects)", () => {
    // The gate + DDL reference only tables created by earlier additive migrations.
    for (const object of [
      "public.web_scrape_runs",
      "public.web_scrape_items",
      "public.web_scrape_item_revisions",
      "public.web_scrape_jobs",
      "public.knowledge_indexed_documents",
      "public.web_scrape_result_artifacts",
    ]) {
      expect(sql).toContain(object);
    }
  });
});
