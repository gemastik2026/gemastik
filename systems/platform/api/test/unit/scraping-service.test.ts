import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/common/errors";
import { ScrapingService, type ScrapeScope } from "../../src/scraping/scraping.service";

const ACTOR_ID = "80000000-0000-4000-8000-000000000001";
const JOB_ID = "10000000-0000-4000-8000-000000000001";
const PLATFORM_SPACE_ID = "50000000-0000-4000-8000-000000000001";
const INSTITUTION_SPACE_ID = "50000000-0000-4000-8000-000000000002";
const INSTITUTION_ID = "60000000-0000-4000-8000-000000000001";

const platformScope: ScrapeScope = {
  actorId: ACTOR_ID,
  portal: "platform",
  institutionId: null,
  institutionSlug: null,
};

const workspaceScope: ScrapeScope = {
  actorId: ACTOR_ID,
  portal: "workspace",
  institutionId: INSTITUTION_ID,
  institutionSlug: "acme",
};

function jobRow(spaceId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: JOB_ID,
    operation: "scrape",
    source_url: "https://example.test/faq",
    state: "needs_review",
    counts: {},
    attempt_count: 1,
    last_error_code: null,
    last_error_summary: null,
    options_purged_at: null,
    reviewed_at: null,
    terminal_at: null,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    knowledge_space_id: spaceId,
    owner_scope: spaceId === PLATFORM_SPACE_ID ? "platform" : "institution",
    institution_id: spaceId === PLATFORM_SPACE_ID ? null : INSTITUTION_ID,
    institution_slug: spaceId === PLATFORM_SPACE_ID ? null : "acme",
    institution_name: spaceId === PLATFORM_SPACE_ID ? null : "Acme",
    institution_status: spaceId === PLATFORM_SPACE_ID ? null : "active",
    ...overrides,
  };
}

function createService(
  resolveJobSpace: () => string | null,
  resolveInstitutionSpace: () => string | null,
  job?: Record<string, unknown> | null,
) {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes("select knowledge_space_id from public.web_scrape_jobs")) {
      const spaceId = resolveJobSpace();
      return spaceId ? [{ knowledge_space_id: spaceId }] : [];
    }
    if (sql.includes("from public.institutions")) {
      return [{ id: INSTITUTION_ID, slug: "acme" }];
    }
    if (sql.includes("from public.knowledge_spaces")) {
      const spaceId =
        params?.[0] === INSTITUTION_ID ? resolveInstitutionSpace() : PLATFORM_SPACE_ID;
      return spaceId ? [{ id: spaceId }] : [];
    }
    if (sql.includes("from public.web_scrape_jobs j")) {
      return job ? [job] : [];
    }
    if (sql.includes("count(*)")) return [{ count: "0" }];
    if (sql.includes("select public.create_web_scrape_job(")) {
      return [{ create_web_scrape_job: JOB_ID }];
    }
    return [];
  });
  const service = new ScrapingService({ query } as never, {} as never);
  return { service, query };
}

describe("ScrapingService platform cross-owner access", () => {
  it("resolves an institution-owned job from a platform context without an explicit target", async () => {
    const { service, query } = createService(
      () => INSTITUTION_SPACE_ID,
      () => INSTITUTION_SPACE_ID,
      jobRow(INSTITUTION_SPACE_ID),
    );

    const detail = await service.get(platformScope, JOB_ID);

    expect(detail.id).toBe(JOB_ID);
    expect(detail.owner).toMatchObject({
      ownerScope: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: "acme",
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("where j.id = $1 and j.knowledge_space_id = $2"),
      [JOB_ID, INSTITUTION_SPACE_ID],
    );
  });

  it("keeps a workspace context unable to read a foreign job", async () => {
    const { service } = createService(
      () => INSTITUTION_SPACE_ID,
      () => INSTITUTION_SPACE_ID,
      null,
    );

    await expect(service.get(workspaceScope, JOB_ID)).rejects.toMatchObject({
      status: 404,
      code: "WEB_SCRAPE_JOB_NOT_FOUND",
    });
  });

  it("returns the created institution job for a platform admin create", async () => {
    const { service } = createService(
      () => INSTITUTION_SPACE_ID,
      () => INSTITUTION_SPACE_ID,
      jobRow(INSTITUTION_SPACE_ID),
    );

    const detail = await service.create(
      platformScope,
      {
        owner: { kind: "institution", institutionId: INSTITUTION_ID },
        operation: "scrape",
        sourceUrl: "https://example.test/faq",
        options: {},
      },
      "90000000-0000-4000-8000-000000000001",
    );

    expect(detail.id).toBe(JOB_ID);
    expect(detail.owner.institutionId).toBe(INSTITUTION_ID);
  });
});

describe("ScrapingService.get error handling", () => {
  it("returns not found when a platform job id does not exist", async () => {
    const { service } = createService(
      () => null,
      () => null,
      null,
    );

    const error = await service.get(platformScope, JOB_ID).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 404, code: "WEB_SCRAPE_JOB_NOT_FOUND" });
  });
});
