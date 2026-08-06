import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiRequestError } from "@/lib/api/request";
import { parseScrapeJobRequest } from "@/lib/web-scraping/job-schema";
import type { ScrapeJobDetailView, ScrapeJobSummary } from "@/lib/web-scraping/job-types";
import * as retryRoute from "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/retry/route";
import * as cancelRoute from "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/cancel/route";
import * as failRoute from "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/fail/route";

const APP_URL = "https://app.example";
const SLUG = "acme";
const IDEMPOTENCY_KEY = "7ac0fd2c-0be3-4c6e-a0d8-25d46e6887c0";
const JOB_ID = "10000000-0000-4000-8000-000000000001";
const RESULT_ID = "10000000-0000-4000-8000-000000000002";
const ACTOR_ID = "10000000-0000-4000-8000-000000000010";
const INSTITUTION_ID = "10000000-0000-4000-8000-000000000011";

const validScrapeRequest = {
  operation: "scrape",
  sourceUrl: "https://example.go.id/informasi",
  options: {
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
};

const jobSummary: ScrapeJobSummary = {
  id: JOB_ID,
  operation: "scrape",
  sourceUrl: "https://example.go.id/informasi",
  state: "queued",
  counts: {
    discovered: 0,
    acquired: 0,
    failed: 0,
    needsReview: 0,
    indexing: 0,
    indexed: 0,
    rejected: 0,
  },
  attemptCount: 1,
  allowedActions: ["cancel"],
  failure: null,
  optionsPurgedAt: null,
  owner: {
    ownerScope: "institution",
    institutionId: INSTITUTION_ID,
    institutionSlug: "dinas",
    institutionName: "Dinas Kominfo",
    institutionStatus: "active",
  },
  createdAt: "2026-08-02T00:00:00Z",
  updatedAt: "2026-08-02T00:00:00Z",
};

const jobDetail: ScrapeJobDetailView = {
  ...jobSummary,
  attempts: [],
  results: { items: [], nextCursor: null },
  knowledgeLinks: [],
  reviewedAt: null,
  terminalAt: null,
};

const purgedDetail: ScrapeJobDetailView = {
  ...jobDetail,
  state: "completed",
  allowedActions: ["open_knowledge_items"],
  optionsPurgedAt: "2026-08-02T01:00:00Z",
};

const mocks = vi.hoisted(() => ({
  requireApiInstitutionAdmin: vi.fn(),
  createScrapeJob: vi.fn(),
  mutateScrapeJob: vi.fn(),
  reviewScrapeJob: vi.fn(),
  createScrapeJobsFromMapSelections: vi.fn(),
  getScrapeJobCollection: vi.fn(),
  getScrapeJobDetail: vi.fn(),
  loadResultArtifact: vi.fn(),
}));

vi.mock("@/lib/api/auth", () => ({
  requireApiInstitutionAdmin: mocks.requireApiInstitutionAdmin,
}));

vi.mock("@/lib/web-scraping/job-service", () => ({
  createScrapeJob: mocks.createScrapeJob,
  mutateScrapeJob: mocks.mutateScrapeJob,
  reviewScrapeJob: mocks.reviewScrapeJob,
  createScrapeJobsFromMapSelections: mocks.createScrapeJobsFromMapSelections,
}));

vi.mock("@/lib/web-scraping/queries", () => ({
  getScrapeJobCollection: mocks.getScrapeJobCollection,
  getScrapeJobDetail: mocks.getScrapeJobDetail,
  loadResultArtifact: mocks.loadResultArtifact,
}));

function mutationRequest(
  url: string,
  body = {},
  overrides: { origin?: string | null; idempotencyKey?: string; contentType?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": overrides.contentType ?? "application/json",
    "idempotency-key": overrides.idempotencyKey ?? IDEMPOTENCY_KEY,
  };
  if (overrides.origin !== undefined) {
    if (overrides.origin === null) delete headers["origin"];
    else headers["origin"] = overrides.origin;
  } else {
    headers["origin"] = APP_URL;
  }
  return new NextRequest(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("scrape-jobs route", () => {
  beforeEach(() => {
    vi.stubEnv("APP_URL", APP_URL);
    mocks.requireApiInstitutionAdmin.mockReset();
    mocks.requireApiInstitutionAdmin.mockResolvedValue({
      actor: {
        id: ACTOR_ID,
        email: "editor@example.go.id",
        displayName: "Editor",
        globalRole: null,
        disabled: false,
        memberships: [{
          institutionId: INSTITUTION_ID,
          institutionSlug: SLUG,
          institutionName: "Acme",
          institutionLogoUrl: "",
          institutionStatus: "active",
          membershipStatus: "active",
          role: "institution_admin",
        }],
      },
      membership: { institutionId: INSTITUTION_ID, institutionSlug: SLUG },
    });
    mocks.createScrapeJob.mockReset();
    mocks.mutateScrapeJob.mockReset();
    mocks.reviewScrapeJob.mockReset();
    mocks.createScrapeJobsFromMapSelections.mockReset();
    mocks.getScrapeJobCollection.mockReset();
    mocks.getScrapeJobDetail.mockReset();
    mocks.loadResultArtifact.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("POST /scrape-jobs", () => {
    it("creates a job and returns 201 with a safe view that never carries request options", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      mocks.createScrapeJob.mockResolvedValue(jobDetail);

      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": IDEMPOTENCY_KEY,
            origin: APP_URL,
          },
          body: JSON.stringify(validScrapeRequest),
        },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });

      expect(response.status).toBe(201);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(mocks.createScrapeJob).toHaveBeenCalledWith({
        slug: SLUG,
        actorId: ACTOR_ID,
        idempotencyKey: IDEMPOTENCY_KEY,
        body: validScrapeRequest,
      });
      const body = await response.json();
      expect(body).not.toEqual(
        expect.objectContaining({ requestOptions: expect.anything() }),
      );
      expect(body.allowedActions).toEqual(["cancel"]);
      expect(JSON.stringify(body)).not.toContain("requestOptions");
      expect(JSON.stringify(body)).not.toContain("apiKey");
    });

    it("requires a UUID Idempotency-Key header", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: APP_URL,
          },
          body: JSON.stringify(validScrapeRequest),
        },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("IDEMPOTENCY_KEY_MISSING");
    });

    it("rejects a malformed Idempotency-Key with a stable 400", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
        { idempotencyKey: "not-a-uuid" },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("IDEMPOTENCY_KEY_INVALID");
    });

    it("rejects a missing Origin on creation", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
        { origin: null },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("ORIGIN_MISSING");
    });

    it("rejects a cross-site Origin on creation", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
        { origin: "https://evil.example" },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("ORIGIN_MISMATCH");
    });

    it("rejects a wrong media type with a stable 400", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
        { contentType: "text/plain" },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("CONTENT_TYPE_UNSUPPORTED");
    });

    it("rejects an oversized body with a stable 400", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        { operation: "scrape", blob: "x".repeat(70 * 1024) },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("REQUEST_BODY_TOO_LARGE");
    });

    it("rejects unsupported operations or unknown fields with a stable 400", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const invalidBody = { ...validScrapeRequest, operation: "extract" };
      let zodError: unknown;
      try {
        parseScrapeJobRequest(invalidBody);
      } catch (caught) {
        zodError = caught;
      }
      mocks.createScrapeJob.mockRejectedValue(zodError);
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        invalidBody,
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe("INVALID_REQUEST_BODY");
      expect(Array.isArray(body.errors)).toBe(true);
    });

    it("returns 409 for the same key with a different request checksum before purge", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      mocks.createScrapeJob.mockRejectedValue(
        Object.assign(new Error("WEB_SCRAPE_IDEMPOTENCY_CONFLICT"), {
          code: "WEB_SCRAPE_IDEMPOTENCY_CONFLICT",
        }),
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(409);
    });

    it("replays the existing safe resource for a duplicate key, never recreating options after purge", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      mocks.createScrapeJob.mockResolvedValue(purgedDetail);
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.id).toBe(JOB_ID);
      expect(body.optionsPurgedAt).toBe("2026-08-02T01:00:00Z");
      expect(body).not.toEqual(
        expect.objectContaining({ requestOptions: expect.anything() }),
      );
      expect(JSON.stringify(body)).not.toContain("requestOptions");
    });

    it("returns the established authorization response for tenant mismatch or non-admin", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      mocks.requireApiInstitutionAdmin.mockRejectedValue(
        new ApiRequestError(403, "INSTITUTION_ADMIN_REQUIRED"),
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("INSTITUTION_ADMIN_REQUIRED");
    });
  });

  describe("GET /scrape-jobs", () => {
    it("returns a bounded cursor collection with a private no-store response", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      mocks.getScrapeJobCollection.mockResolvedValue({
        items: [jobSummary],
        nextCursor: "next-page",
      });
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs?limit=10`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(mocks.getScrapeJobCollection).toHaveBeenCalledWith({
        context: expect.objectContaining({
          actorId: ACTOR_ID,
          portal: "workspace",
          contextInstitutionId: INSTITUTION_ID,
          contextInstitutionSlug: SLUG,
        }),
        query: expect.objectContaining({ limit: 10 }),
      });
      const body = await response.json();
      expect(body.nextCursor).toBe("next-page");
      expect(JSON.stringify(body)).not.toContain("requestOptions");
    });

    it("rejects malformed query parameters with a stable 400", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs?limit=abc`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(400);
    });
  });

  describe("GET /scrape-jobs/[jobId]", () => {
    it("returns 200 with the safe detail view", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      mocks.getScrapeJobDetail.mockResolvedValue(jobDetail);
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.id).toBe(JOB_ID);
      expect(body.allowedActions).toEqual(["cancel"]);
      expect(JSON.stringify(body)).not.toContain("requestOptions");
    });

    it("returns 404 when the job is not found in this tenant", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      mocks.getScrapeJobDetail.mockResolvedValue(null);
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(404);
      expect((await response.json()).error).toBe("WEB_SCRAPE_JOB_NOT_FOUND");
    });

    it("returns bounded cursor results from the detail page", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      mocks.getScrapeJobDetail.mockResolvedValue({
        ...jobDetail,
        results: { items: [], nextCursor: "next-page" },
      });
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}?cursor=abc`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      const body = await response.json();
      expect(body.results.nextCursor).toBe("next-page");
    });

    it("emits a validated result artifact when resultId and artifact are both present", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      mocks.loadResultArtifact.mockResolvedValue(
        new Response("artifact-bytes", {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" },
        }),
      );
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}?resultId=${RESULT_ID}&artifact=html&download=true`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("artifact-bytes");
      expect(mocks.loadResultArtifact).toHaveBeenCalledWith({
        context: expect.objectContaining({
          actorId: ACTOR_ID,
          portal: "workspace",
          contextInstitutionId: INSTITUTION_ID,
          contextInstitutionSlug: SLUG,
        }),
        jobId: JOB_ID,
        resultId: RESULT_ID,
        artifact: "html",
      });
    });

    it("rejects artifact query parameters that are not given together with a stable 400", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}?resultId=${RESULT_ID}`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(400);
    });

    it("rejects an invalid job UUID with a stable 400", async () => {
      const { GET } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/not-a-uuid`,
      );
      const response = await GET(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: "not-a-uuid" }),
      });
      expect(response.status).toBe(400);
    });
  });

  describe("DELETE /scrape-jobs/[jobId]", () => {
    it("returns 204 only after the service confirms deletion", async () => {
      const { DELETE } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      mocks.mutateScrapeJob.mockResolvedValue(null);
      const deleteRequest = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}`,
        {
          method: "DELETE",
          headers: { "idempotency-key": IDEMPOTENCY_KEY, origin: APP_URL },
        },
      );
      const response = await DELETE(deleteRequest, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(204);
      expect(mocks.mutateScrapeJob).toHaveBeenCalledWith({
        slug: SLUG,
        actorId: ACTOR_ID,
        jobId: JOB_ID,
        action: "delete",
        idempotencyKey: IDEMPOTENCY_KEY,
      });
    });

    it("requires the Idempotency-Key header before deletion", async () => {
      const { DELETE } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route"
      );
      const deleteRequest = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}`,
        { method: "DELETE", headers: { origin: APP_URL } },
      );
      const response = await DELETE(deleteRequest, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("IDEMPOTENCY_KEY_MISSING");
    });
  });

  for (const [action, route] of [
    ["retry", retryRoute],
    ["cancel", cancelRoute],
    ["fail", failRoute],
  ] as const) {
    describe(`POST /scrape-jobs/[jobId]/${action}`, () => {
      it("applies the action and returns the safe job view", async () => {
        mocks.mutateScrapeJob.mockResolvedValue(jobDetail);
        const request = mutationRequest(
          `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/${action}`,
          {},
        );
        const response = await route.POST(request, {
          params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
        });
        expect(response.status).toBe(200);
        expect(mocks.mutateScrapeJob).toHaveBeenCalledWith({
          slug: SLUG,
          actorId: ACTOR_ID,
          jobId: JOB_ID,
          action,
          idempotencyKey: IDEMPOTENCY_KEY,
        });
        const body = await response.json();
        expect(body.allowedActions).toEqual(["cancel"]);
        expect(JSON.stringify(body)).not.toContain("requestOptions");
      });

      it("rejects an empty-mutation body that is not the strict empty object", async () => {
        const request = mutationRequest(
          `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/${action}`,
          { extra: true },
        );
        const response = await route.POST(request, {
          params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
        });
        expect(response.status).toBe(400);
      });

      it("requires the Idempotency-Key header", async () => {
        const request = mutationRequest(
          `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/${action}`,
          {},
          { idempotencyKey: "not-a-uuid" },
        );
        const response = await route.POST(request, {
          params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
        });
        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe("IDEMPOTENCY_KEY_INVALID");
      });

      it("rejects a cross-site Origin", async () => {
        const request = mutationRequest(
          `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/${action}`,
          {},
          { origin: "https://evil.example" },
        );
        const response = await route.POST(request, {
          params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
        });
        expect(response.status).toBe(400);
      });
    });
  }

  describe("POST /scrape-jobs/[jobId]/review", () => {
    it("reviews decisions and returns the safe job view", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/review/route"
      );
      mocks.reviewScrapeJob.mockResolvedValue(jobDetail);
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/review`,
        { decisions: [{ resultId: RESULT_ID, decision: "approve" }] },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(200);
      expect(mocks.reviewScrapeJob).toHaveBeenCalledWith({
        slug: SLUG,
        actorId: ACTOR_ID,
        jobId: JOB_ID,
        idempotencyKey: IDEMPOTENCY_KEY,
        body: { decisions: [{ resultId: RESULT_ID, decision: "approve" }] },
      });
      expect((await response.json()).id).toBe(JOB_ID);
    });

    it("rejects an invalid review body with a stable 400", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/review/route"
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/review`,
        { decisions: [{ resultId: "not-a-uuid", decision: "approve" }] },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("INVALID_REQUEST_BODY");
    });
  });

  describe("POST /scrape-jobs/[jobId]/selections", () => {
    it("creates jobs from Map selections and returns only safe job links", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/selections/route"
      );
      mocks.createScrapeJobsFromMapSelections.mockResolvedValue({
        jobs: [{ id: JOB_ID, sourceUrl: "https://example.go.id/a", href: `/workspace/${SLUG}/knowledge/web-scraping/jobs/${JOB_ID}` }],
      });
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/selections`,
        { resultIds: [RESULT_ID] },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.jobs[0].id).toBe(JOB_ID);
      expect(JSON.stringify(body)).not.toContain("requestOptions");
      expect(JSON.stringify(body)).not.toContain("apiKey");
    });

    it("rejects an invalid selection body with a stable 400", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/selections/route"
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs/${JOB_ID}/selections`,
        { resultIds: [] },
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, jobId: JOB_ID }),
      });
      expect(response.status).toBe(400);
    });
  });

  describe("shared authorization", () => {
    it("returns 403 INSTITUTION_ADMIN_REQUIRED for non-admin access", async () => {
      const { POST } = await import(
        "@/app/api/workspaces/[institutionSlug]/scrape-jobs/route"
      );
      mocks.requireApiInstitutionAdmin.mockRejectedValue(
        new ApiRequestError(403, "INSTITUTION_ADMIN_REQUIRED"),
      );
      const request = mutationRequest(
        `${APP_URL}/api/workspaces/${SLUG}/scrape-jobs`,
        validScrapeRequest,
      );
      const response = await POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG }),
      });
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("INSTITUTION_ADMIN_REQUIRED");
    });
  });
});
