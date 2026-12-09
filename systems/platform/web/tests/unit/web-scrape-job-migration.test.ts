// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function jobMigrationSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs
    .readdirSync(directory)
    .find((name) => name.endsWith("_web_scrape_jobs_additive.sql"));
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function cleanupMigrationSql() {
  return fs.readFileSync(
    path.join(process.cwd(), "supabase/migrations/20260801110100_web_scrape_jobs_cleanup.sql"),
    "utf8",
  );
}

const sql = jobMigrationSql();
const lower = sql.toLowerCase();

describe("web scrape job additive migration", () => {
  it("declares the job/result enums and the new job-owned tables", () => {
    expect(sql).toContain("create type public.web_scrape_job_state as enum");
    expect(sql).toContain("create type public.web_scrape_result_kind as enum");
    expect(sql).toContain("create type public.web_scrape_result_state as enum");
    expect(sql).toContain("create table public.web_scrape_jobs (");
    expect(sql).toContain("create table public.web_scrape_result_artifacts (");
    expect(sql).toContain("create table public.web_scrape_map_selections (");
    expect(sql).toContain("create table public.web_scrape_idempotency_keys (");
    expect(sql).toContain("create table public.knowledge_indexed_documents (");
  });

  it("carries the single option copy only on web_scrape_jobs", () => {
    expect(sql).toContain("request_options jsonb");
    expect(sql.replace(/\s+/g, " ")).toContain(
      "state <> 'completed' or (request_options is null and options_purged_at is not null)",
    );
    const runTable = sql.match(
      /alter table public\.web_scrape_runs[\s\S]*?(?=create |alter table public\.web_scrape_item_revisions|--)/,
    );
    expect(runTable?.[0] ?? "").not.toContain("add column request_options");
    const revisionAlter = sql.match(
      /alter table public\.web_scrape_item_revisions add column job_id uuid[\s\S]*?;/,
    );
    expect(revisionAlter?.[0] ?? "").not.toContain("request_options");
  });

  it("repurposes attempt and adds automatic retry columns to runs", () => {
    expect(sql).toContain("add column job_id uuid");
    expect(lower).toContain("alter column config_id drop not null");
    expect(lower).toContain("alter column config_snapshot drop not null");
    expect(sql).toContain("add column automatic_retry_count");
    expect(sql).toContain("add column max_automatic_retries");
  });

  it("adds job ownership and mapped result state to revisions", () => {
    expect(sql).toContain("add column job_id uuid,");
    expect(sql).toContain("add column attempt_id uuid,");
    expect(sql).toContain("add column result_kind public.web_scrape_result_kind,");
    expect(sql).toContain("add column result_state public.web_scrape_result_state,");
    expect(sql).toContain("add column knowledge_source_id uuid");
    expect(sql).toContain("result_state = case state");
    expect(sql).toContain(
      "when 'ready_for_review' then 'needs_review'::public.web_scrape_result_state",
    );
  });

  it("establishes the indexed-but-not-serving boundary", () => {
    expect(sql).toContain("add column indexed_revision_id uuid");
    expect(sql).toContain("knowledge_sources_indexed_revision_fkey");
    expect(sql).toContain("unique (revision_id)");
    expect(sql).toContain("unique (workspace_key, document_key)");
    expect(sql).toContain("knowledge_indexed_documents_artifact_shape_check");
    expect(sql).toContain("artifact_bucket in ('knowledge-files', 'web-scrape-files')");
  });

  it("adds the option-free idempotency and selection tables", () => {
    expect(sql).toContain("create table public.web_scrape_idempotency_keys (");
    expect(sql).toContain("checksum_purged_at timestamptz");
    expect(sql).toContain("(request_checksum is not null and checksum_purged_at is null)");
    expect(sql).toContain("(request_checksum is null and checksum_purged_at is not null)");
    expect(sql).toContain("create table public.web_scrape_map_selections (");
    expect(sql).toContain("unique (parent_result_id, target_canonical_url)");
  });

  it("creates the private web-scrape-files storage bucket", () => {
    expect(lower).toContain("'web-scrape-files'");
    expect(sql).toContain("insert into storage.buckets");
    expect(sql).toContain("public = excluded.public");
  });

  it("defines every service-role RPC and grants only service_role", () => {
    for (const fn of [
      "create_web_scrape_job",
      "claim_web_scrape_attempt",
      "renew_web_scrape_attempt_lease",
      "transition_web_scrape_result",
      "request_web_scrape_review",
      "request_web_scrape_retry",
      "request_web_scrape_cancel",
      "fail_web_scrape_job",
      "delete_web_scrape_job",
      "claim_web_scrape_index_result",
      "complete_web_scrape_result_index",
      "claim_web_scrape_options_purge",
      "purge_web_scrape_job_options",
    ]) {
      expect(sql).toContain(`create or replace function public.${fn}`);
    }
    expect(sql).toContain("revoke all on function public.create_web_scrape_job");
    expect(sql).toContain("from public, anon, authenticated");
    expect(sql).toContain("grant execute on function public.create_web_scrape_job");
    expect(sql).toContain("to service_role");
    expect(sql.replace(/\s+/g, " ")).toContain("security definer set search_path = ''");
  });

  it("enables RLS and grants an explicit safe column list, never public", () => {
    expect(sql).toContain("alter table public.web_scrape_jobs enable row level security");
    expect(sql).toContain("web_scrape_jobs_tenant_select");
    expect(sql).toContain("web_scrape_map_selections_tenant_select");
    expect(lower).not.toContain("grant select on public.web_scrape_jobs to public");
    expect(lower).not.toContain("grant all on public.web_scrape_jobs to public");
    expect(sql).toContain("revoke select (request_options) on public.web_scrape_jobs");
    expect(sql).toContain("revoke select (config_snapshot) on public.web_scrape_runs");
  });

  it("adds the one-active-attempt index and the six data indexes", () => {
    expect(sql).toContain("create unique index web_scrape_runs_job_attempt_key");
    expect(sql).toContain("create unique index web_scrape_runs_one_active_job_idx");
    expect(sql).toContain(
      "state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling')",
    );
    expect(sql).toContain("create index web_scrape_jobs_collection_idx");
    expect(sql).toContain("create index web_scrape_results_review_idx");
    expect(sql).toContain("create unique index web_scrape_results_content_checksum_key");
    expect(sql).toContain("create unique index web_scrape_results_attempt_failure_key");
    expect(sql).toContain("create unique index web_scrape_results_discovery_url_key");
  });

  it("derives counts and aggregate state in the database", () => {
    expect(sql).toContain("create or replace function private.recompute_web_scrape_job");
    expect(sql).toContain("for update");
    expect(sql).toContain("state_changed_at");
  });
});

describe("web scrape additive-to-cleanup migration chain", () => {
  const cleanup = cleanupMigrationSql();
  const cleanupLower = cleanup.toLowerCase();

  it("applies the additive ownership columns before the cleanup makes them mandatory", () => {
    expect(sql).toContain("add column job_id uuid");
    expect(sql).toContain("add column result_state public.web_scrape_result_state");
    expect(cleanup).toContain("alter column job_id set not null");
    expect(cleanup).toContain("alter column result_state set not null");
  });

  it("the cleanup removes only the legacy configuration model and keeps the job model", () => {
    for (const dropped of [
      "web_scrape_configs",
      "web_scrape_run_items",
      "web_scrape_bulk_operations",
    ]) {
      expect(cleanupLower).toContain(`drop table public.${dropped}`);
    }
    expect(cleanupLower).not.toContain("drop table public.web_scrape_jobs");
    expect(cleanupLower).not.toContain("drop table public.web_scrape_item_revisions");
    expect(cleanupLower).not.toContain("drop table public.knowledge_indexed_documents");
  });

  it("the cleanup recreates the job RPCs without legacy config columns", () => {
    const createJob = cleanup.match(
      /create or replace function public\.create_web_scrape_job[\s\S]*?\$\$;?/,
    );
    expect(createJob?.[0] ?? "").not.toContain("config_id");
    expect(createJob?.[0] ?? "").not.toContain("config_snapshot");
    const retry = cleanup.match(
      /create or replace function public\.request_web_scrape_retry[\s\S]*?\$\$;?/,
    );
    expect(retry?.[0] ?? "").not.toContain("config_id");
    expect(retry?.[0] ?? "").not.toContain("config_snapshot");
  });
});

describe("web scrape request-options shape repair migration", () => {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs
    .readdirSync(directory)
    .find((name) => name.endsWith("_web_scrape_request_options_shape.sql"));
  expect(filename).toBeDefined();
  const repair = fs.readFileSync(path.join(directory, filename!), "utf8");

  it("repairs legacy full request payloads and stores only options for new jobs", () => {
    expect(repair).toContain("request_options = request_options -> 'options'");
    expect(repair).toContain("p_payload -> 'options'");
    expect(repair).not.toContain("'queued', p_payload, space_row.id");
  });
});

describe("web scrape review decisions migration", () => {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs
    .readdirSync(directory)
    .find((name) => name.endsWith("_web_scrape_review_decisions.sql"));
  expect(filename).toBeDefined();
  const review = fs.readFileSync(path.join(directory, filename!), "utf8");

  it("applies each approve/reject decision to the selected revision", () => {
    expect(review).toContain("create or replace function public.request_web_scrape_review(");
    expect(review).toContain("jsonb_array_elements(p_decisions)");
    expect(review).toContain("web_scrape_item_revisions");
    expect(review).toContain("next_state");
    expect(review).toContain("state = decision.next_state::public.web_scrape_result_state");
    expect(review).not.toContain("set state = 'needs_review'");
  });
});

describe("web scrape result index promotion migration", () => {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs
    .readdirSync(directory)
    .find((name) => name.endsWith("_web_scrape_result_index_promotion.sql"));
  expect(filename).toBeDefined();
  const promotion = fs.readFileSync(path.join(directory, filename!), "utf8");

  it("records the indexed artifact in the Knowledge source graph", () => {
    expect(promotion).toContain(
      "create or replace function public.complete_web_scrape_result_index(",
    );
    expect(promotion).toContain("insert into public.knowledge_sources");
    expect(promotion).toContain("insert into public.knowledge_source_revisions");
    expect(promotion).toContain("insert into public.knowledge_indexed_documents");
    expect(promotion).toContain("indexed_revision_id = v_promoted_revision_id");
    expect(promotion).toContain("knowledge_source_id = v_source.id");
    expect(promotion).toContain("perform private.recompute_web_scrape_job(v_job.id)");
  });
});

describe("web scrape retry enqueue migration", () => {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs
    .readdirSync(directory)
    .find((name) => name.endsWith("_web_scrape_retry_enqueue.sql"));
  expect(filename).toBeDefined();
  const retry = fs.readFileSync(path.join(directory, filename!), "utf8");

  it("reopens retryable results and creates a queued attempt", () => {
    expect(retry).toContain("create or replace function public.request_web_scrape_retry(");
    expect(retry).toContain("insert into public.web_scrape_runs");
    expect(retry).toContain("state = 'retrying'");
    expect(retry).toContain("next_attempt");
    expect(retry).toContain("web_scrape_item_revisions");
  });
});

describe("web scrape auto publication migration", () => {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs
    .readdirSync(directory)
    .find((name) => name.endsWith("_web_scrape_auto_publish.sql"));
  const migration = filename ? fs.readFileSync(path.join(directory, filename), "utf8") : "";

  it("enqueues publication after an auto-publish result is indexed", () => {
    expect(migration).toContain("request_options ->> 'autoPublish'");
    expect(migration).toContain("after update of state on public.web_scrape_item_revisions");
    expect(migration).toContain("insert into public.knowledge_publication_jobs");
    expect(migration).toContain("new.knowledge_source_id");
    expect(migration).toContain("new.promoted_revision_id");
    expect(migration).toContain("publication_action = 'publish'");
  });
});
