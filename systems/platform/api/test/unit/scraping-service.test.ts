import { createHash } from "node:crypto";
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
  const query = vi.fn((sql: string, params?: unknown[]) => {
    try {
      if (sql.includes("select knowledge_space_id from public.web_scrape_jobs")) {
        const spaceId = resolveJobSpace();
        return Promise.resolve(spaceId ? [{ knowledge_space_id: spaceId }] : []);
      }
      if (sql.includes("from public.institutions")) {
        return Promise.resolve([{ id: INSTITUTION_ID, slug: "acme" }]);
      }
      if (sql.includes("from public.knowledge_spaces")) {
        const spaceId =
          params?.[0] === INSTITUTION_ID ? resolveInstitutionSpace() : PLATFORM_SPACE_ID;
        return Promise.resolve(spaceId ? [{ id: spaceId }] : []);
      }
      if (sql.includes("from public.web_scrape_jobs j")) {
        return Promise.resolve(job ? [job] : []);
      }
      if (sql.includes("count(*)")) return Promise.resolve([{ count: "0" }]);
      if (sql.includes("select public.create_web_scrape_job(")) {
        return Promise.resolve([{ create_web_scrape_job: JOB_ID }]);
      }
      return Promise.resolve([]);
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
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

const RESULT_ID = "20000000-0000-4000-8000-000000000001";
const ORIGINAL_CHECKSUM = "a".repeat(64);

function createDraftService(overrides: { saveError?: Error | undefined } = {}) {
  const query = vi.fn((sql: string, params?: unknown[]) => {
    try {
      if (sql.includes("from public.knowledge_spaces")) {
        if (params?.[0] === INSTITUTION_ID) return Promise.resolve([{ id: INSTITUTION_SPACE_ID }]);
        if (params?.[0] === INSTITUTION_SPACE_ID) {
          return Promise.resolve([{ owner_scope: "institution", institution_id: INSTITUTION_ID }]);
        }
        return Promise.resolve([{ owner_scope: "platform", institution_id: null }]);
      }
      if (sql.includes("select public.save_web_scrape_markdown_draft(")) {
        if (overrides.saveError) throw overrides.saveError;
        return Promise.resolve([{ checksum: params?.[7] }]);
      }
      return Promise.resolve([]);
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
  });
  const storage = {
    buckets: { scrape: "web-scrape-files" },
    putObject: vi.fn().mockResolvedValue(undefined),
    deleteObject: vi.fn().mockResolvedValue(undefined),
  };
  const service = new ScrapingService({ query } as never, storage as never);
  return { service, query, storage };
}

describe("ScrapingService Markdown drafts", () => {
  it("stores Markdown as a draft artifact using the opened version checksum", async () => {
    const { service, query, storage } = createDraftService();
    const markdown = "# Draf editorial\n\nIsi yang akan diindeks.";
    const checksum = createHash("sha256").update(markdown).digest("hex");

    const result = await service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
      markdown,
      expectedChecksum: ORIGINAL_CHECKSUM,
    });

    expect(result).toEqual({ checksum, markdown });
    expect(storage.putObject).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `${INSTITUTION_ID}/${JOB_ID}/${RESULT_ID}/draft-${checksum}.md`,
        contentType: "text/markdown",
      }),
    );
    expect(query).toHaveBeenCalledWith(expect.stringContaining("save_web_scrape_markdown_draft"), [
      ACTOR_ID,
      "workspace",
      INSTITUTION_ID,
      "acme",
      JOB_ID,
      RESULT_ID,
      `${INSTITUTION_ID}/${JOB_ID}/${RESULT_ID}/draft-${checksum}.md`,
      checksum,
      Buffer.byteLength(markdown),
      ORIGINAL_CHECKSUM,
    ]);
  });

  it("rejects empty Markdown without writing a draft artifact", async () => {
    const { service, storage } = createDraftService();

    await expect(
      service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
        markdown: "   \n",
        expectedChecksum: ORIGINAL_CHECKSUM,
      }),
    ).rejects.toMatchObject({ status: 400, code: "WEB_SCRAPE_MARKDOWN_DRAFT_INVALID" });
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it("returns 409 when another reviewer already saved a newer version", async () => {
    const { service } = createDraftService({
      saveError: new Error("WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT"),
    });

    await expect(
      service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
        markdown: "# Draf",
        expectedChecksum: ORIGINAL_CHECKSUM,
      }),
    ).rejects.toMatchObject({ status: 409, code: "WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT" });
  });

  it("does not reveal a foreign Workspace job when saving a draft", async () => {
    const { service, storage } = createDraftService({
      saveError: new Error("RESOURCE_SCOPE_FORBIDDEN"),
    });

    await expect(
      service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
        markdown: "# Draf",
        expectedChecksum: ORIGINAL_CHECKSUM,
      }),
    ).rejects.toMatchObject({ status: 404, code: "WEB_SCRAPE_JOB_NOT_FOUND" });
    expect(storage.deleteObject).toHaveBeenCalled();
  });

  it("requires an approve decision to carry the selected version checksum", async () => {
    const { service } = createDraftService();

    await expect(
      service.review(
        workspaceScope,
        JOB_ID,
        { decisions: [{ resultId: RESULT_ID, decision: "approve" }] },
        "90000000-0000-4000-8000-000000000001",
      ),
    ).rejects.toMatchObject({ status: 400, code: "WEB_SCRAPE_REVIEW_VERSION_REQUIRED" });
  });

  it("passes the selected version checksum to the review RPC", async () => {
    const { service, query } = createDraftService();

    await service.review(
      workspaceScope,
      JOB_ID,
      {
        decisions: [
          { resultId: RESULT_ID, decision: "approve", checksum: ORIGINAL_CHECKSUM },
          { resultId: "20000000-0000-4000-8000-000000000002", decision: "reject" },
        ],
      },
      "90000000-0000-4000-8000-000000000001",
    );

    const reviewCall = query.mock.calls.find(([sql]) => sql.includes("request_web_scrape_review"));
    expect(reviewCall).toBeTruthy();
    const decisions = JSON.parse(String(reviewCall?.[1]?.[5])) as unknown[];
    expect(decisions).toEqual([
      {
        result_id: RESULT_ID,
        next_state: "indexing",
        expected_checksum: ORIGINAL_CHECKSUM,
      },
      {
        result_id: "20000000-0000-4000-8000-000000000002",
        next_state: "rejected",
        expected_checksum: null,
      },
    ]);
  });
});
