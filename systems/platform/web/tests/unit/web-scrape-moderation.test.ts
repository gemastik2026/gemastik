import { describe, expect, it } from "vitest";
import { ADMIN_FAILED_REVIEW, toReviewNextState } from "@/lib/web-scraping/moderation";

describe("review decisions", () => {
  it("approve maps needs_review to indexing only", () => {
    expect(toReviewNextState("approve")).toBe("indexing");
  });

  it("reject maps needs_review to the terminal rejected state", () => {
    expect(toReviewNextState("reject")).toBe("rejected");
  });

  it("exposes the stable admin-failed-review code used by job-level Fail", () => {
    expect(ADMIN_FAILED_REVIEW).toBe("ADMIN_FAILED_REVIEW");
  });
});
