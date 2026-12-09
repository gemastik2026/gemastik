import { describe, expect, it } from "vitest";
import { createKnowledgeParseMetadata } from "@/lib/knowledge/parse-metadata";

describe("knowledge parse metadata", () => {
  it("always selects the full knowledge parser profile", () => {
    expect(
      createKnowledgeParseMetadata({
        parseJobKey: "a".repeat(64),
        filename: "alur-ppid.png",
        mediaType: "image/png",
        inputChecksum: "b".repeat(64),
      }),
    ).toEqual({
      parseJobKey: "a".repeat(64),
      filename: "alur-ppid.png",
      mediaType: "image/png",
      inputChecksum: "b".repeat(64),
      parseProfile: "knowledge",
    });
  });
});
