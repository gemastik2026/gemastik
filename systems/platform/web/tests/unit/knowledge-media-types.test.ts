import { describe, expect, it } from "vitest";
import { normalizeKnowledgeMediaType } from "@/lib/knowledge/schema";

describe("normalizeKnowledgeMediaType", () => {
  it.each([
    ["application/pdf", "application/pdf"],
    ["image/png", "image/png"],
    ["image/jpeg", "image/jpeg"],
    ["image/webp", "image/webp"],
    [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
    [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
  ])("forwards %s unchanged", (input, expected) => {
    expect(normalizeKnowledgeMediaType(input)).toBe(expected);
  });
});
