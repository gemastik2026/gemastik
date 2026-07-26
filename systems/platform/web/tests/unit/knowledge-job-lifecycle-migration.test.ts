import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function lifecycleGuardSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.readdirSync(directory).find((name) => name.endsWith("_knowledge_job_lifecycle_guard.sql"));
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function completionLockOrderSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.readdirSync(directory).find((name) => name.endsWith("_knowledge_completion_lock_order.sql"));
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function sourceFirstWorkerSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.readdirSync(directory).find((name) => name.endsWith("_knowledge_worker_source_first_locks.sql"));
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function retryInPlaceSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.readdirSync(directory).find((name) => name.endsWith("_retry_knowledge_source_in_place.sql"));
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

describe("knowledge job lifecycle migration", () => {
  it("keeps an active source ready when a replacement revision is claimed", () => {
    const sql = lifecycleGuardSql();
    expect(sql).toContain("create or replace function public.claim_knowledge_job");
    expect(sql).toContain("case when s.active_revision_id is null then 'processing'::public.processing_status else 'ready'::public.processing_status end");
  });

  it("serializes completion and leaves a newer active revision in place", () => {
    const sql = lifecycleGuardSql();
    expect(sql).toContain("create or replace function public.complete_knowledge_job");
    expect(sql).toContain("for update;");
    expect(sql).toContain("r.revision_number > job_revision_number");
    expect(sql).toContain("active_revision_id = job.revision_id");
    expect(sql).toContain("case when locked_source.active_revision_id is null then 'pending'::public.processing_status else 'ready'::public.processing_status end");
  });

  it("locks the source before reloading and locking the completing job", () => {
    const sql = completionLockOrderSql();
    expect(sql).toContain("select source_id, institution_id into target_source_id, target_institution_id");
    const sourceLock = sql.indexOf("select * into locked_source from public.knowledge_sources");
    const jobLock = sql.indexOf("select * into job from public.knowledge_jobs where id = job_id for update");
    expect(sourceLock).toBeGreaterThan(-1);
    expect(jobLock).toBeGreaterThan(sourceLock);
  });

  it("uses source-before-job locking for claim and terminal failure", () => {
    const sql = sourceFirstWorkerSql();
    expect(sql).toContain("create or replace function public.claim_knowledge_job");
    expect(sql).toContain("for update of s skip locked");
    expect(sql).toContain("select * into claimed_job from public.knowledge_jobs where id = candidate_job_id for update");
    expect(sql).toContain("locked_source.is_active");
    expect(sql).toContain("create or replace function public.fail_knowledge_job");
    const failureSourceLock = sql.indexOf("select * into locked_source from public.knowledge_sources");
    const failureJobLock = sql.lastIndexOf("select * into job from public.knowledge_jobs where id = job_id for update");
    expect(failureSourceLock).toBeGreaterThan(-1);
    expect(failureJobLock).toBeGreaterThan(failureSourceLock);
    expect(sql).toContain("retryable and job.attempt < 3");
  });

  it("retries a source in place without creating another user-facing revision", () => {
    const sql = retryInPlaceSql();
    expect(sql).toContain("create or replace function public.retry_knowledge_source");
    expect(sql).toContain("order by revision.revision_number desc");
    expect(sql).toContain("insert into public.knowledge_jobs");
    expect(sql).toContain("'knowledge.reindex_requested'");
    expect(sql).not.toContain("insert into public.knowledge_source_revisions");
  });
});
