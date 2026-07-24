import { describe, expect, it } from "vitest";
import { agentVersionSnapshotSchema } from "@/lib/agents/version-schema";

describe("agentVersionSnapshotSchema", () => {
  it("is exported and parses a V3 snapshot", () => {
    const snapshot = {
      schemaVersion: 3,
      model: "gemma4:31b",
      embeddingModel: "nomic-embed-text",
      id: crypto.randomUUID(),
      name: "Test Agent",
      description: "A test",
      instructions: "Do things",
      fallbackMessage: "Sorry",
      skills: [],
      agentKnowledge: [],
      scenarios: [],
      runtime: {
        accessPolicies: [],
        resources: [],
        documentPolicy: { uploadMode: "disabled", maxBytes: 0, mimeTypes: [] },
      },
    };
    const result = agentVersionSnapshotSchema.parse(snapshot);
    expect(result.schemaVersion).toBe(3);
  });

  it("rejects an invalid snapshot", () => {
    expect(() => agentVersionSnapshotSchema.parse({ schemaVersion: 99 })).toThrow();
  });
});
