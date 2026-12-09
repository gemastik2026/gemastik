import { describe, expect, it } from "vitest";
import {
  institutionScope,
  platformScope,
  qualifiedMcpToolName,
  scopeBasePath,
  scopeColumns,
  skillStorageKey,
} from "@/lib/resources/scope";

describe("ResourceScope", () => {
  it("projects platform ownership without an institution", () => {
    const scope = platformScope();
    expect(scopeColumns(scope)).toEqual({
      ownerScope: "platform",
      institutionId: null,
    });
    expect(scopeBasePath(scope)).toBe("/platform");
  });

  it("projects institution ownership from trusted membership data", () => {
    const scope = institutionScope({
      institutionId: "00000000-0000-4000-8000-000000000002",
      institutionSlug: "dinkes",
    });
    expect(scopeColumns(scope)).toEqual({
      ownerScope: "institution",
      institutionId: "00000000-0000-4000-8000-000000000002",
    });
    expect(scopeBasePath(scope)).toBe("/workspace/dinkes");
  });

  it("builds exact platform Storage and qualified MCP names", () => {
    expect(
      skillStorageKey(platformScope(), {
        skillId: "skill-id",
        revisionId: "revision-id",
        fileChecksum: "abc123",
      }),
    ).toBe("platform/skill-id/revision-id/abc123");
    expect(qualifiedMcpToolName(platformScope(), "search")).toBe("platform/search");
  });

  it("keeps institution resources in the institution namespace", () => {
    const scope = institutionScope({
      institutionId: "00000000-0000-4000-8000-000000000002",
      institutionSlug: "dinkes",
    });
    expect(
      skillStorageKey(scope, {
        skillId: "skill-id",
        revisionId: "revision-id",
        fileChecksum: "abc123",
      }),
    ).toBe("00000000-0000-4000-8000-000000000002/skill-id/revision-id/abc123");
    expect(qualifiedMcpToolName(scope, "search")).toBe("dinkes/search");
  });
});
