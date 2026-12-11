import { describe, expect, it } from "vitest";
import {
  resourceCacheTags,
  resourceDetailPath,
  resourcePortalBasePath,
  resourceRevalidationPaths,
  runtimeEligibilityCacheTags,
} from "@/lib/resources/cache";

const institutionId = "20000000-0000-4000-8000-000000000001";
const sourceId = "20000000-0000-4000-8000-000000000002";

describe("resource cache invalidation", () => {
  it("emits Platform, institution, and resource detail tags for an institution-owned resource", () => {
    expect(
      resourceCacheTags({
        domain: "knowledge",
        ownerScope: "institution",
        institutionId,
        resourceId: sourceId,
      }),
    ).toEqual([
      "knowledge:platform",
      "knowledge:institution:" + institutionId,
      "knowledge:institution:" + institutionId + ":resource:" + sourceId,
    ]);
  });

  it("emits Platform and resource detail tags for a platform-owned resource", () => {
    expect(
      resourceCacheTags({
        domain: "skills",
        ownerScope: "platform",
        institutionId: null,
        resourceId: sourceId,
      }),
    ).toEqual(["skills:platform", "skills:platform:resource:" + sourceId]);
  });

  it("always includes the Platform collection tag even without a resource", () => {
    expect(
      resourceCacheTags({
        domain: "mcp",
        ownerScope: "institution",
        institutionId,
      }),
    ).toEqual(["mcp:platform", "mcp:institution:" + institutionId]);
  });

  it("rejects an institution owner without an institution id", () => {
    expect(() =>
      resourceCacheTags({
        domain: "knowledge",
        ownerScope: "institution",
        institutionId: null,
      }),
    ).toThrow("RESOURCE_OWNER_MISSING");
  });

  it("revalidates the Platform collection and the actual workspace for an institution scope", () => {
    expect(
      resourceRevalidationPaths({
        domain: "knowledge",
        scope: { kind: "institution", institutionId, institutionSlug: "dinas" },
        resourceId: sourceId,
      }),
    ).toEqual([
      "/platform/knowledge",
      "/workspace/dinas",
      "/workspace/dinas/knowledge",
      "/platform/knowledge/" + sourceId,
      "/workspace/dinas/knowledge/" + sourceId,
    ]);
  });

  it("revalidates the workspace overview so summary counts match the list after a change", () => {
    const paths = resourceRevalidationPaths({
      domain: "mcp",
      scope: { kind: "institution", institutionId, institutionSlug: "dinas" },
      resourceId: sourceId,
    });
    expect(paths).toContain("/workspace/dinas");
    expect(paths).toContain("/workspace/dinas/mcp");
  });

  it("revalidates only Platform paths for a platform scope", () => {
    expect(
      resourceRevalidationPaths({
        domain: "skills",
        scope: { kind: "platform" },
        resourceId: sourceId,
      }),
    ).toEqual(["/platform/skills", "/platform", "/platform/skills/" + sourceId]);
  });

  it("maps scraping detail under the jobs sub-path and collection under web-scraping", () => {
    expect(resourcePortalBasePath("scraping", null)).toBe("/platform/knowledge/web-scraping");
    expect(resourcePortalBasePath("scraping", "dinas")).toBe(
      "/workspace/dinas/knowledge/web-scraping",
    );
    expect(resourceDetailPath("/platform/knowledge/web-scraping", "scraping", sourceId)).toBe(
      "/platform/knowledge/web-scraping/jobs/" + sourceId,
    );
    expect(
      resourceRevalidationPaths({
        domain: "scraping",
        scope: { kind: "platform" },
        resourceId: sourceId,
      }),
    ).toEqual([
      "/platform/knowledge/web-scraping",
      "/platform",
      "/platform/knowledge/web-scraping/jobs/" + sourceId,
    ]);
  });

  it("emits runtime eligibility tags for the global Agent's view", () => {
    expect(
      runtimeEligibilityCacheTags({
        domain: "skills",
        ownerScope: "platform",
        institutionId: null,
      }),
    ).toEqual(["skills:runtime:platform"]);
    expect(
      runtimeEligibilityCacheTags({
        domain: "knowledge",
        ownerScope: "institution",
        institutionId,
      }),
    ).toEqual(["knowledge:runtime:platform", "knowledge:runtime:institution:" + institutionId]);
  });
});
