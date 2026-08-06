import { afterEach, describe, expect, it } from "vitest";
import { adminClient, anonymousClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

function jobPayload(operation: "scrape" | "crawl" | "map", sourceUrl: string, options: Record<string, unknown>) {
  return { operation, sourceUrl, options };
}

type WebScrapeFixture = {
  adminId: string;
  institutionId: string;
  institutionSlug: string;
  cleanup: () => Promise<void>;
};

async function seedWebScrapeFixture(): Promise<WebScrapeFixture> {
  const db = adminClient();
  const suffix = crypto.randomUUID();
  const created = await db.auth.admin.createUser({
    email: `scrape-${suffix}@example.invalid`,
    password: "Only-for-confirmed-development-42!",
    email_confirm: true,
  });
  if (created.error || !created.data?.user) throw created.error ?? new Error("fixture user creation failed");
  const adminId = created.data.user.id;
  await db.from("profiles").upsert({ id: adminId, email: created.data.user.email ?? adminId });
  const institutionId = crypto.randomUUID();
  const institution = await db.from("institutions").insert({
    id: institutionId,
    name: `Scrape ${suffix}`,
    slug: `scrape-${suffix}`,
    status: "active",
    created_by: adminId,
  } as never).select("id").single();
  if (institution.error) throw institution.error;
  const member = await db.from("institution_members").insert({
    institution_id: institutionId,
    user_id: adminId,
    role: "institution_admin",
    status: "active",
  } as never);
  if (member.error) throw member.error;
  const cleanup = async () => {
    await db.from("institution_members").delete().eq("institution_id", institutionId);
    await db.from("institutions").delete().eq("id", institutionId);
    await db.auth.admin.deleteUser(adminId);
  };
  return { adminId, institutionId, institutionSlug: `scrape-${suffix}`, cleanup };
}

suite("web scrape control plane", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("creates a scrape job with one queued attempt and replays the idempotency key", async () => {
    const fixture = await seedWebScrapeFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const key = crypto.randomUUID();
    const checksum = "a".repeat(64);
    const payload = jobPayload("scrape", "https://example.go.id/berita", { onlyMainContent: true });

    const first = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      payload,
      p_key: key,
      p_checksum: checksum,
    } as never);
    expect(first.error).toBeNull();
    expect(first.data).toBeTruthy();
    const replay = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      payload,
      p_key: key,
      p_checksum: checksum,
    } as never);
    expect(replay.error).toBeNull();
    expect(replay.data).toBe(first.data);

    const { data: attempt, error: attemptError } = await db
      .from("web_scrape_runs")
      .select("job_id, attempt, state")
      .eq("job_id", first.data!)
      .single();
    expect(attemptError).toBeNull();
    expect(attempt).toMatchObject({ attempt: 1, state: "queued" });
  });

  it("denies browser roles access to request_options and job creation", async () => {
    const fixture = await seedWebScrapeFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const created = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_payload: jobPayload("map", "https://example.go.id", { limit: 100 }),
      p_key: crypto.randomUUID(),
      p_checksum: "b".repeat(64),
    } as never);
    expect(created.error).toBeNull();

    const browser = anonymousClient();
    const deniedSelect = await browser.from("web_scrape_jobs").select("request_options").limit(1);
    expect(deniedSelect.error?.code).toBe("42501");
    const deniedCreate = await browser.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_payload: jobPayload("scrape", "https://example.go.id/x", { onlyMainContent: true }),
      p_key: crypto.randomUUID(),
      p_checksum: "c".repeat(64),
    } as never);
    expect(deniedCreate.error?.code).toBe("42501");
  });

  it("purges map options to completion after durable discovery", async () => {
    const fixture = await seedWebScrapeFixture();
    cleanup = fixture.cleanup;
    const db = adminClient();
    const created = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_payload: jobPayload("map", "https://example.go.id", { limit: 100 }),
      p_key: crypto.randomUUID(),
      p_checksum: "d".repeat(64),
    } as never);
    expect(created.error).toBeNull();
    await db.from("web_scrape_jobs")
      .update({ state: "purging" } as never)
      .eq("id", created.data!);

    const purge = await db.rpc("purge_web_scrape_job_options", {
      job_id: created.data!,
      worker_id: "integration-worker",
    } as never);
    expect(purge.error).toBeNull();

    const { data: job, error } = await db
      .from("web_scrape_jobs")
      .select("state, request_options, options_purged_at")
      .eq("id", created.data!)
      .single();
    expect(error).toBeNull();
    expect(job).toMatchObject({ state: "completed", request_options: null });
    expect((job as Record<string, unknown> | null)?.options_purged_at).not.toBeNull();
  });

  it("job Fail marks every unreviewed result failed/retryable while preserving indexed results", async () => {
    const fixture = await seedWebScrapeFixture();
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const { jobId, resultId } = await seedReviewableJob(db, fixture, {
      results: ["needs_review", "indexed"],
    });

    const failed = await db.rpc("fail_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_job_id: jobId,
      p_key: crypto.randomUUID(),
      p_checksum: "f".repeat(64),
    } as never);
    expect(failed.error).toBeNull();

    const { data: result, error: resultError } = await db
      .from("web_scrape_item_revisions")
      .select("state, failure_code, retryable")
      .eq("id", resultId)
      .single();
    expect(resultError).toBeNull();
    expect(result).toMatchObject({
      state: "failed",
      failure_code: "ADMIN_FAILED_REVIEW",
      retryable: true,
    });
    const { data: preserved } = await db.from("web_scrape_item_revisions")
      .select("state")
      .eq("job_id", jobId)
      .eq("state", "indexed" as never);
    expect(preserved).toHaveLength(1);
    const { data: job } = await db.from("web_scrape_jobs")
      .select("state, request_options")
      .eq("id", jobId)
      .single();
    expect(job).toMatchObject({ state: "failed" });
    expect((job as Record<string, unknown> | null)?.request_options).not.toBeNull();
  });

  it("an all-rejected review retains options and leaves the job failed", async () => {
    const fixture = await seedWebScrapeFixture();
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const { jobId, resultId } = await seedReviewableJob(db, fixture, { results: ["needs_review"] });

    const review = await db.rpc("request_web_scrape_review", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_job_id: jobId,
      p_decisions: [{ result_id: resultId, next_state: "rejected" }],
      p_key: crypto.randomUUID(),
      p_checksum: "9".repeat(64),
    } as never);
    expect(review.error).toBeNull();

    const { data: job, error } = await db.from("web_scrape_jobs")
      .select("state, request_options")
      .eq("id", jobId)
      .single();
    expect(error).toBeNull();
    expect(job).toMatchObject({ state: "failed" });
    expect((job as Record<string, unknown> | null)?.request_options).not.toBeNull();
    const { data: result } = await db.from("web_scrape_item_revisions")
      .select("state")
      .eq("id", resultId)
      .single();
    expect(result?.state).toBe("rejected");
  });

  it("Delete soft-hides the failed job, clears options, and retains indexed results", async () => {
    const fixture = await seedWebScrapeFixture();
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const { jobId } = await seedReviewableJob(db, fixture, {
      results: ["failed", "indexed"],
      jobState: "failed",
    });

    const deleted = await db.rpc("delete_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_job_id: jobId,
      p_key: crypto.randomUUID(),
      p_checksum: "8".repeat(64),
    } as never);
    expect(deleted.error).toBeNull();

    const { data: job } = await db.from("web_scrape_jobs")
      .select("state, request_options, deleted_at, options_purged_at")
      .eq("id", jobId)
      .single();
    expect((job as Record<string, unknown> | null)?.deleted_at).not.toBeNull();
    expect((job as Record<string, unknown> | null)?.options_purged_at).not.toBeNull();
    expect((job as Record<string, unknown> | null)?.request_options).toBeNull();

    const { data: remaining } = await db.from("web_scrape_item_revisions")
      .select("state")
      .eq("job_id", jobId)
      .order("state" as never);
    expect(remaining?.map((row) => row.state)).toEqual(["indexed"]);
  });

  it("denies browser roles from reading or forging another tenant's job/result relationships", async () => {
    const fixture = await seedWebScrapeFixture();
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const { jobId } = await seedReviewableJob(db, fixture, { results: ["needs_review"] });
    const browser = anonymousClient();

    const deniedRead = await browser.from("web_scrape_jobs")
      .select("id")
      .eq("id", jobId)
      .maybeSingle();
    expect(deniedRead.error?.code).toBe("42501");

    const deniedTransition = await browser.rpc("transition_web_scrape_result", {
      result_id: jobId,
      expected_state: "needs_review",
      next_state: "indexed",
      worker_id: "attacker-worker",
    } as never);
    expect(deniedTransition.error?.code).toBe("42501");

    const deniedDelete = await browser.rpc("delete_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_job_id: jobId,
      p_key: crypto.randomUUID(),
      p_checksum: "d".repeat(64),
    } as never);
    expect(deniedDelete.error?.code).toBe("42501");
  });
});

type Untyped = ReturnType<typeof adminClient>;

type SeededReviewableJob = {
  jobId: string;
  resultId: string;
};

async function seedReviewableJob(
  db: ReturnType<typeof adminClient>,
  fixture: WebScrapeFixture,
  options: {
    results?: Array<"needs_review" | "failed" | "indexed" | "rejected">;
    jobState?: "needs_review" | "failed";
  } = {},
): Promise<SeededReviewableJob> {
  const created = await db.rpc("create_web_scrape_job", {
    p_actor_id: fixture.adminId,
    p_portal: "workspace",
    p_context_institution_id: fixture.institutionId,
    p_context_institution_slug: fixture.institutionSlug,
    p_payload: jobPayload("scrape", "https://example.go.id/a", { onlyMainContent: true }),
    p_key: crypto.randomUUID(),
    p_checksum: "e".repeat(64),
  } as never);
  if (created.error) throw created.error;
  const jobId = created.data!;
  const { data: jobSpace } = await db.from("web_scrape_jobs")
    .select("knowledge_space_id")
    .eq("id", jobId)
    .single();
  const spaceId = jobSpace?.knowledge_space_id;
  if (!spaceId) throw new Error("created job has no Space");
  const { data: run } = await db.from("web_scrape_runs")
    .select("id")
    .eq("job_id", jobId)
    .single();
  const results = options.results ?? ["needs_review"];
  let firstResultId = "";
  for (const resultState of results) {
    const itemId = crypto.randomUUID();
    await db.from("web_scrape_items").insert({
      id: itemId,
      knowledge_space_id: spaceId,
      canonical_url: `https://example.go.id/${resultState}`,
    } as never);
    const resultId = crypto.randomUUID();
    await db.from("web_scrape_item_revisions").insert({
      id: resultId,
      knowledge_space_id: spaceId,
      item_id: itemId,
      run_id: run!.id,
      attempt_id: run!.id,
      job_id: jobId,
      canonical_url: `https://example.go.id/${resultState}`,
      state: resultState,
      result_kind: "content",
      final_url: `https://example.go.id/${resultState}`,
      media_type: "text/markdown",
      byte_size: 12,
      raw_checksum: "a".repeat(64),
      normalized_checksum: "b".repeat(64),
      original_storage_key: `${spaceId}/job/${resultId}/md`,
      candidate_workspace_key: "c".repeat(64),
      candidate_document_key: "d".repeat(64),
    } as never);
    if (!firstResultId) firstResultId = resultId;
  }
  await db.from("web_scrape_jobs").update({ state: options.jobState ?? "needs_review" } as never)
    .eq("id", jobId)
    .eq("knowledge_space_id", spaceId);
  return { jobId, resultId: firstResultId };
}
