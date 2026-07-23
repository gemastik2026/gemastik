import { describe, expect, it } from "vitest";
import {
  labelDiffPath,
  publicationBlockerHref,
  resolveVersionSelection,
} from "@/lib/publication/view-model";
import type { PublishedVersion } from "@/lib/publication/types";

function fakeVersion(overrides: Partial<PublishedVersion> & { id: string }): PublishedVersion {
  return {
    number: 1,
    snapshot: null,
    publisherId: "",
    publisherName: "",
    publishedAt: "2025-01-01T00:00:00Z",
    active: false,
    ...overrides,
  };
}

describe("resolveVersionSelection", () => {
  const versions = [
    fakeVersion({ id: "v3", number: 3, publishedAt: "2025-03-01T00:00:00Z" }),
    fakeVersion({ id: "v2", number: 2, publishedAt: "2025-02-01T00:00:00Z" }),
    fakeVersion({ id: "v1", number: 1, publishedAt: "2025-01-01T00:00:00Z" }),
  ];

  it("defaults to newest (to) and oldest (from) when no selection given", () => {
    const sel = resolveVersionSelection(versions, {});
    expect(sel.from?.id).toBe("v1");
    expect(sel.to?.id).toBe("v3");
  });

  it("uses explicit from/to ids", () => {
    const sel = resolveVersionSelection(versions, { from: "v1", to: "v2" });
    expect(sel.from?.id).toBe("v1");
    expect(sel.to?.id).toBe("v2");
  });

  it("falls back to defaults when raw ids do not match any version", () => {
    const sel = resolveVersionSelection(versions, { from: "nonexistent", to: "missing" });
    expect(sel.from?.id).toBe("v1");
    expect(sel.to?.id).toBe("v3");
  });

  it("returns null pair for empty array", () => {
    const sel = resolveVersionSelection([], {});
    expect(sel.from).toBeNull();
    expect(sel.to).toBeNull();
  });
});

describe("labelDiffPath", () => {
  it("returns Indonesian label for known root paths", () => {
    expect(labelDiffPath("name")).toBe("Nama agent");
    expect(labelDiffPath("description")).toBe("Deskripsi");
    expect(labelDiffPath("fallbackMessage")).toBe("Pesan fallback");
  });

  it("returns Indonesian label for indexed paths", () => {
    expect(labelDiffPath("skills[0].name")).toBe("Nama skill");
    expect(labelDiffPath("skills[0].fields[1].label")).toBe("Label field");
    expect(labelDiffPath("skills[2].tools[0].toolId")).toBe("Tool MCP");
  });

  it("falls back to raw path when unknown", () => {
    expect(labelDiffPath("some.unknown.path")).toBe("some.unknown.path");
  });
});

describe("publicationBlockerHref", () => {
  it("returns edit route for identity blocker", () => {
    expect(publicationBlockerHref("my-slug", "agent-1", "IDENTITY_COMPLETE"))
      .toBe("/workspace/my-slug/agents/agent-1/edit");
  });

  it("returns knowledge route for knowledge blocker", () => {
    expect(publicationBlockerHref("s", "a", "REQUIRED_KNOWLEDGE_READY"))
      .toBe("/workspace/s/knowledge");
  });

  it("returns mcp route for tool blocker", () => {
    expect(publicationBlockerHref("s", "a", "REQUIRED_TOOLS_READY"))
      .toBe("/workspace/s/mcp");
    expect(publicationBlockerHref("s", "a", "MCP_HEALTHY"))
      .toBe("/workspace/s/mcp");
  });

  it("returns scenarios route for scenarios blocker", () => {
    expect(publicationBlockerHref("s", "a", "REQUIRED_SCENARIOS_PASSED"))
      .toBe("/workspace/s/agents/a/scenarios");
  });
});
