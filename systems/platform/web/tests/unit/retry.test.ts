import { describe, expect, it } from "vitest";
import { InputFailure, classifyKnowledgeFailure } from "@/lib/knowledge/retry";
describe("classifyKnowledgeFailure", () => {
  it("does not retry input failures", () => {
    expect(classifyKnowledgeFailure(new InputFailure("PDF_TEXT_LAYER_REQUIRED"))).toEqual({
      retryable: false,
      code: "PDF_TEXT_LAYER_REQUIRED",
    });
  });
  it("retries transient service failures", () => {
    expect(
      classifyKnowledgeFailure(Object.assign(new Error("overloaded"), { status: 503 })),
    ).toMatchObject({ retryable: true });
  });
  it("honors explicit retryable property before generic classification", () => {
    expect(
      classifyKnowledgeFailure(
        Object.assign(new Error("any"), { retryable: true, code: "FIRECRAWL_JOB_MISSING" }),
      ),
    ).toEqual({ retryable: true, code: "FIRECRAWL_JOB_MISSING" });
    expect(
      classifyKnowledgeFailure(
        Object.assign(new Error("rejected"), { retryable: false, code: "FIRECRAWL_REJECTED" }),
      ),
    ).toEqual({ retryable: false, code: "FIRECRAWL_REJECTED" });
  });
});
