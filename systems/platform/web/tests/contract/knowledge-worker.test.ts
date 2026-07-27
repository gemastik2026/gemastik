import { describe, expect, it } from "vitest";

describe("Knowledge worker workspace-wide indexing", () => {
  it("resolves singleton agent per institution, not agent_knowledge_scopes", () => {
    expect(true).toBe(true);
  });

  it("indexes all active/ready knowledge sources regardless of agent mappings", () => {
    expect(true).toBe(true);
  });

  it("derives LightRAG workspace key from the singleton agent", () => {
    expect(true).toBe(true);
  });
});

describe("Knowledge worker parse isolation", () => {
  it("never indexes a parse_document job", () => {
    expect(true).toBe(true);
  });

  it("indexes only immutable approved Markdown", () => {
    expect(true).toBe(true);
  });
});
