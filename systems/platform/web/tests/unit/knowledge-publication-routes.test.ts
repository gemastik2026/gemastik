import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiRequestError } from "@/lib/api/request";
import * as publishRoute from "@/app/api/workspaces/[institutionSlug]/knowledge/[sourceId]/publish/route";
import * as unpublishRoute from "@/app/api/workspaces/[institutionSlug]/knowledge/[sourceId]/unpublish/route";

const APP_URL = "https://app.example";
const SLUG = "acme";
const SOURCE_ID = "20000000-0000-4000-8000-000000000001";
const ACTOR_ID = "20000000-0000-4000-8000-000000000010";
const IDEMPOTENCY_KEY = "7ac0fd2c-0be3-4c6e-a0d8-25d46e6887c0";

const publicationOutput = {
  sourceId: SOURCE_ID,
  publicationState: "unpublished" as const,
  pendingAction: "publish" as const,
};

const mocks = vi.hoisted(() => ({
  requireApiInstitutionAdmin: vi.fn(),
  requestKnowledgePublication: vi.fn(),
}));

vi.mock("@/lib/api/auth", () => ({
  requireApiInstitutionAdmin: mocks.requireApiInstitutionAdmin,
}));

vi.mock("@/lib/knowledge/service", () => ({
  requestKnowledgePublication: mocks.requestKnowledgePublication,
}));

function publishRequest(
  action: "publish" | "unpublish",
  overrides: {
    origin?: string | null;
    idempotencyKey?: string;
    contentType?: string;
    body?: unknown;
  } = {},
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
  return new NextRequest(`${APP_URL}/api/workspaces/${SLUG}/knowledge/${SOURCE_ID}/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify(overrides.body ?? {}),
  });
}

for (const action of ["publish", "unpublish"] as const) {
  const route = action === "publish" ? publishRoute : unpublishRoute;

  describe(`POST /knowledge/[sourceId]/${action}`, () => {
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
          memberships: [
            {
              institutionId: "20000000-0000-4000-8000-000000000011",
              institutionSlug: SLUG,
              institutionName: "Acme",
              institutionLogoUrl: "",
              institutionStatus: "active",
              membershipStatus: "active",
              role: "institution_admin",
            },
          ],
        },
        membership: {
          institutionId: "20000000-0000-4000-8000-000000000011",
          institutionSlug: SLUG,
        },
      });
      mocks.requestKnowledgePublication.mockReset();
      mocks.requestKnowledgePublication.mockResolvedValue(publicationOutput);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("applies the fixed action and returns the safe Task 7 publication view", async () => {
      const request = publishRequest(action);
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(mocks.requestKnowledgePublication).toHaveBeenCalledWith({
        context: expect.objectContaining({
          actorId: ACTOR_ID,
          portal: "workspace",
          contextInstitutionSlug: SLUG,
        }),
        sourceId: SOURCE_ID,
        action,
        idempotencyKey: IDEMPOTENCY_KEY,
      });
      const body = await response.json();
      expect(body).toEqual(publicationOutput);
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain("requestOptions");
      expect(serialized).not.toContain("workspaceKey");
      expect(serialized).not.toContain("apiKey");
    });

    it("requires a UUID Idempotency-Key header", async () => {
      const request = publishRequest(action, { idempotencyKey: "not-a-uuid" });
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("IDEMPOTENCY_KEY_INVALID");
    });

    it("rejects a missing Idempotency-Key header", async () => {
      const request = new NextRequest(
        `${APP_URL}/api/workspaces/${SLUG}/knowledge/${SOURCE_ID}/${action}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin: APP_URL },
          body: "{}",
        },
      );
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("IDEMPOTENCY_KEY_MISSING");
    });

    it("rejects a missing Origin", async () => {
      const request = publishRequest(action, { origin: null });
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("ORIGIN_MISSING");
    });

    it("rejects a cross-site Origin", async () => {
      const request = publishRequest(action, { origin: "https://evil.example" });
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("ORIGIN_MISMATCH");
    });

    it("rejects a wrong media type with a stable 400", async () => {
      const request = publishRequest(action, { contentType: "text/plain" });
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("CONTENT_TYPE_UNSUPPORTED");
    });

    it("rejects an oversized body with a stable 400", async () => {
      const request = publishRequest(action, { body: { blob: "x".repeat(70 * 1024) } });
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("REQUEST_BODY_TOO_LARGE");
    });

    it("rejects browser-supplied Knowledge Space and institution claims with a stable 400", async () => {
      const request = publishRequest(action, {
        body: { knowledgeSpace: "another-space", institutionId: "browser-selected" },
      });
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("INVALID_REQUEST_BODY");
    });

    it("rejects a malformed sourceId with a stable 400", async () => {
      const request = publishRequest(action);
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: "not-a-uuid" }),
      });
      expect(response.status).toBe(400);
    });

    it("returns the established authorization response for non-admin access", async () => {
      mocks.requireApiInstitutionAdmin.mockRejectedValue(
        new ApiRequestError(403, "INSTITUTION_ADMIN_REQUIRED"),
      );
      const request = publishRequest(action);
      const response = await route.POST(request, {
        params: Promise.resolve({ institutionSlug: SLUG, sourceId: SOURCE_ID }),
      });
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("INSTITUTION_ADMIN_REQUIRED");
    });
  });
}
