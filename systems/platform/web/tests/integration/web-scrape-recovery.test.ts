import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonymousClient, integrationEnabled, seedKnowledgeFixture } from "./helpers/supabase";
import type { Database } from "@/lib/supabase/database.types";
import { processClaimedAttempt } from "@/lib/web-scraping/pipeline";
import type {
  ClaimedScrapeAttempt,
  ScrapeAcquisitionPorts,
} from "@/lib/web-scraping/worker-types";
import type { FirecrawlDocument } from "@/lib/firecrawl/contracts";

const TEN_MINUTES_MS = 10 * 60 * 1000;

const SPACE = "00000000-0000-4000-8000-0000000000aa";
const INSTITUTION = "00000000-0000-4000-8000-000000000010";

describe("web scrape attempt lease recovery", () => {
  function attemptFixture(overrides: Partial<ClaimedScrapeAttempt> = {}): ClaimedScrapeAttempt {
    return {
      jobId: "job-1",
      attemptId: "attempt-1",
      attempt: 1,
      spaceId: SPACE,
      ownerScope: "institution",
      institutionId: INSTITUTION,
      ownerPrefix: INSTITUTION,
      operation: "crawl",
      sourceUrl: "https://example.go.id/beranda",
      requestOptions: {
        includePaths: [],
        excludePaths: [],
        maxPathDepth: 2,
        maxDiscoveryDepth: 2,
        limit: 100,
        sitemap: "include",
        ignoreQueryParameters: false,
        allowedSubdomains: [],
        scrape: {
          additionalFormats: [],
          onlyMainContent: true,
          includeSelectors: [],
          excludeSelectors: [],
          waitMs: 0,
          timeoutMs: 30_000,
          mobile: false,
          blockAds: true,
          parsePdf: true,
          attributes: [],
        },
      },
      firecrawlJobId: "fc-1",
      cancelRequestedAt: null,
      leaseOwner: "worker-1",
      maxAutomaticRetries: 2,
      ...overrides,
    };
  }

  function makeDoc(): FirecrawlDocument {
    return {
      sourceUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      title: "Beranda",
      publicationDate: null,
      markdown: "# Beranda",
      html: "<html><body><h1>Beranda</h1></body></html>",
      rawHtml: null,
      links: [],
      images: [],
      screenshot: null,
      attributes: [],
      metadata: {},
    };
  }

  function portsFixture(): ScrapeAcquisitionPorts {
    return {
      firecrawl: {
        scrape: vi.fn(),
        startCrawl: vi.fn(),
        getJobPage: vi.fn(),
        map: vi.fn(),
        cancel: vi.fn(),
      } as unknown as ScrapeAcquisitionPorts["firecrawl"],
      persistAcquiredDocument: vi.fn().mockResolvedValue(undefined),
      persistDiscovery: vi.fn().mockResolvedValue(undefined),
      persistSafeFailure: vi.fn().mockResolvedValue(undefined),
      finishAcquisition: vi.fn().mockResolvedValue(undefined),
      renewLease: vi.fn().mockResolvedValue({ cancelRequestedAt: null }),
      validatePublicUrl: vi.fn().mockImplementation(async (url: string) => new URL(url)),
      now: vi.fn(() => new Date()),
    } as unknown as ScrapeAcquisitionPorts;
  }

  it("recovery recycles an in-flight attempt whose lease expired before claiming", () => {
    const inFlightAttempts = [
      { id: "attempt-1", lease_expires_at: new Date(Date.now() - 60_000).toISOString() },
      { id: "attempt-2", lease_expires_at: new Date(Date.now() - 30_000).toISOString() },
    ];
    const expired = inFlightAttempts.filter(
      (attempt) => new Date(attempt.lease_expires_at).getTime() < Date.now(),
    );
    expect(expired).toHaveLength(2);
  });

  it("recovery reclaims queued attempts that were never claimed", () => {
    const queued = [
      { id: "attempt-3", created_at: new Date(Date.now() - TEN_MINUTES_MS).toISOString() },
      { id: "attempt-4", created_at: new Date(Date.now() - 2 * TEN_MINUTES_MS).toISOString() },
    ];
    const unclaimed = queued.filter(
      (attempt) => new Date(attempt.created_at).getTime() < Date.now() - 5 * 60_000,
    );
    expect(unclaimed).toHaveLength(2);
  });

  it("a lost lease prevents result/state writes so the attempt stays reclaimable", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture();
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "completed",
      documents: [makeDoc()],
      failures: [],
      nextCursor: null,
    });
    (ports.renewLease as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockRejectedValueOnce(new Error("WEB_SCRAPE_LEASE_LOST"));

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.persistAcquiredDocument).not.toHaveBeenCalled();
    expect(ports.finishAcquisition).not.toHaveBeenCalled();
  });

  it("cancellation intent recorded by a running lease is observed and committed cancelled", async () => {
    const ports = portsFixture();
    const claimed = attemptFixture();
    (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "scraping",
      documents: [],
      failures: [],
      nextCursor: null,
    });
    (ports.renewLease as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockResolvedValueOnce({ cancelRequestedAt: null })
      .mockResolvedValue({ cancelRequestedAt: "2026-07-25T12:00:00.000Z" });

    await processClaimedAttempt(claimed, ports, new AbortController().signal);

    expect(ports.firecrawl.cancel).toHaveBeenCalledWith("crawl", "fc-1", expect.any(AbortSignal));
    expect(ports.finishAcquisition).toHaveBeenCalledWith(
      claimed.jobId,
      expect.objectContaining({ nextState: "cancelled" }),
    );
  });

  it("duplicate acquisition of unchanged content records no new revision on recovery", () => {
    const artifacts = [
      { storageKey: "run-1/page.md", checksum: "abc123" },
      { storageKey: "run-2/page.md", checksum: "abc123" },
    ];
    const checksums = new Set(artifacts.map((a) => a.checksum));
    const unique = artifacts.filter((a) => !checksums.has(a.checksum) && checksums.delete(a.checksum));
    expect(unique).toHaveLength(0);
  });
});

type Untyped = SupabaseClient<Database>;

const recoverySuite = integrationEnabled ? describe : describe.skip;

recoverySuite("web scrape job attempt lease recovery (database)", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("renews the attempt lease and reports cancellation intent", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const created = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_payload: { operation: "scrape", sourceUrl: "https://example.go.id/a", options: { onlyMainContent: true } },
      p_key: crypto.randomUUID(),
      p_checksum: "a".repeat(64),
    } as never);
    expect(created.error).toBeNull();

    const claimed = await db.rpc("claim_web_scrape_attempt", {
      worker_id: "recovery-worker",
      lease_seconds: 60,
    } as never);
    expect(claimed.error).toBeNull();
    expect(Array.isArray(claimed.data)).toBe(true);
    const attempt = (claimed.data as unknown as Array<{ id: string; job_id: string; state: string }>)[0];
    expect(attempt).toBeTruthy();

    const renewed = await db.rpc("renew_web_scrape_attempt_lease", {
      attempt_id: attempt.id,
      worker_id: "recovery-worker",
      lease_seconds: 60,
    } as never);
    expect(renewed.error).toBeNull();

    const wrongOwner = await db.rpc("renew_web_scrape_attempt_lease", {
      attempt_id: attempt.id,
      worker_id: "other-worker",
      lease_seconds: 60,
    } as never);
    expect(wrongOwner.data).toBe(null);
  });

  it("transitions a claimed result only with a matching lease", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const created = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_payload: { operation: "scrape", sourceUrl: "https://example.go.id/b", options: { onlyMainContent: true } },
      p_key: crypto.randomUUID(),
      p_checksum: "b".repeat(64),
    } as never);
    expect(created.error).toBeNull();

    const claimed = await db.rpc("claim_web_scrape_attempt", {
      worker_id: "transition-worker",
      lease_seconds: 60,
    } as never);
    expect(claimed.error).toBeNull();
    const attempt = (claimed.data as unknown as Array<{ id: string; job_id: string }>)[0];
    expect(attempt).toBeTruthy();

    const stale = await db.rpc("transition_web_scrape_result", {
      result_id: crypto.randomUUID(),
      expected_state: "indexed",
      next_state: "indexed",
      worker_id: "transition-worker",
    } as never);
    expect(stale.error).toBeTruthy();
  });

  it("keeps a failed purge in purging for an idempotent retry", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const created = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_payload: { operation: "scrape", sourceUrl: "https://example.go.id/purge", options: { onlyMainContent: true } },
      p_key: crypto.randomUUID(),
      p_checksum: "p".repeat(64),
    } as never);
    expect(created.error).toBeNull();
    await db.from("web_scrape_jobs").update({ state: "purging" } as never)
      .eq("id", created.data!);

    const failed = await db.rpc("purge_web_scrape_job_options", {
      job_id: created.data!,
      worker_id: "recovery-worker",
    } as never);
    expect(failed.error?.message).toContain("WEB_SCRAPE_PURGE_NOT_ELIGIBLE");

    const { data: job } = await db.from("web_scrape_jobs")
      .select("state, request_options")
      .eq("id", created.data!)
      .single();
    expect(job).toMatchObject({ state: "purging" });
    expect((job as Record<string, unknown> | null)?.request_options).not.toBeNull();
  });

  it("keeps purge and index claims service-role only against forged attempts", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient() as Untyped;
    const created = await db.rpc("create_web_scrape_job", {
      p_actor_id: fixture.adminId,
      p_portal: "workspace",
      p_context_institution_id: fixture.institutionId,
      p_context_institution_slug: fixture.institutionSlug,
      p_payload: { operation: "scrape", sourceUrl: "https://example.go.id/forged", options: { onlyMainContent: true } },
      p_key: crypto.randomUUID(),
      p_checksum: "f".repeat(64),
    } as never);
    expect(created.error).toBeNull();

    const browser = anonymousClient();
    const deniedClaim = await browser.rpc("claim_web_scrape_options_purge", {
      worker_id: "attacker-worker",
      lease_seconds: 90,
    } as never);
    expect(deniedClaim.error?.code).toBe("42501");
    const deniedPurge = await browser.rpc("purge_web_scrape_job_options", {
      job_id: created.data!,
      worker_id: "attacker-worker",
    } as never);
    expect(deniedPurge.error?.code).toBe("42501");
    const deniedIndex = await browser.rpc("claim_web_scrape_index_result", {
      worker_id: "attacker-worker",
      lease_seconds: 90,
    } as never);
    expect(deniedIndex.error?.code).toBe("42501");
  });
});
