import { describe, expect, it } from "vitest";
import { sanitizeKnowledgeHtml } from "@/lib/knowledge/service";

describe("sanitizeKnowledgeHtml", () => {
  it("removes scripts", () => {
    expect(sanitizeKnowledgeHtml('<script>alert(1)</script><h1>SOP</h1>')).toBe("<h1>SOP</h1>");
  });

  it("removes iframes", () => {
    expect(sanitizeKnowledgeHtml('<iframe src="x"></iframe><p>Content</p>')).toBe("<p>Content</p>");
  });

  it("removes remote image references", () => {
    const result = sanitizeKnowledgeHtml('<img src="https://evil.invalid/a.png"><h1>SOP</h1>');
    expect(result).toBe("<h1>SOP</h1>");
  });
});
