import { describe, expect, it } from "vitest";
import { diffSnapshots } from "@/lib/publication/diff";

function snapshot(suffix: "before" | "after") {
  return {
    schemaVersion: 1,
    model: "gemma4:31b",
    embeddingModel: "nomic-embed-text",
    id: "00000000-0000-4000-8000-000000000001",
    name: `Agent ${suffix}`,
    description: `Description ${suffix}`,
    instructions: `Instructions ${suffix}`,
    fallbackMessage: `Fallback ${suffix}`,
    skills: [{
      id: "00000000-0000-4000-8000-000000000002",
      name: `Skill ${suffix}`,
      description: "",
      instructions: "",
      active: true,
      sortOrder: 1,
      fields: [{
        id: "00000000-0000-4000-8000-000000000003",
        fieldKey: "email",
        label: `Email ${suffix}`,
        fieldType: "email",
        required: true,
        sortOrder: 1,
        validation: { pattern: suffix === "before" ? "a" : "b" },
      }],
      knowledge: [{ sourceId: `source-${suffix}`, required: true }],
      tools: [{ toolId: `tool-${suffix}`, required: true, mutation: false, requiresConfirmation: suffix === "after" }],
    }],
    agentKnowledge: [{ sourceId: `agent-source-${suffix}`, required: false }],
    scenarios: [{
      id: "00000000-0000-4000-8000-000000000004",
      name: `Scenario ${suffix}`,
      input: `Input ${suffix}`,
      required: true,
      assertions: { citationRequired: suffix === "after", allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" },
    }],
    endpoint: `https://${suffix}.invalid`,
    encrypted_credential: `secret-${suffix}`,
    nested: {
      credential_iv: `iv-${suffix}`,
      credential_tag: `tag-${suffix}`,
      embedding: [suffix === "before" ? 1 : 2],
      content_text: `content-${suffix}`,
      storage_path: `path-${suffix}`,
      document: `document-${suffix}`,
      vector: `vector-${suffix}`,
    },
  };
}

describe("diffSnapshots", () => {
  it("shows identity, skill, field rule, knowledge, tool policy, scenario, and fallback changes", () => {
    const rows = diffSnapshots(snapshot("before"), snapshot("after"));
    const paths = rows.map((row) => row.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toEqual(expect.arrayContaining([
      "description",
      "fallbackMessage",
      "instructions",
      "name",
      "skills[0].fields[0].label",
      "skills[0].fields[0].validation.pattern",
      "skills[0].knowledge[0].sourceId",
      "skills[0].name",
      "skills[0].tools[0].requiresConfirmation",
      "skills[0].tools[0].toolId",
      "agentKnowledge[0].sourceId",
      "scenarios[0].assertions.citationRequired",
      "scenarios[0].input",
    ]));
  });

  it("defensively excludes endpoint, credential, document, vector, content, and storage keys at any depth", () => {
    const left = snapshot("before") as unknown as Record<string, unknown>;
    const right = snapshot("after") as unknown as Record<string, unknown>;
    left.name = { endpoint: "nested-secret-before", label: "Malformed before" };
    right.name = { endpoint: "nested-secret-after", label: "Malformed after" };
    const leftSkills = left.skills as Array<Record<string, unknown>>;
    const rightSkills = right.skills as Array<Record<string, unknown>>;
    ((leftSkills[0].fields as Array<Record<string, unknown>>)[0].validation as Record<string, unknown>).options = [{ credential_tag: "nested-tag-before" }];
    ((rightSkills[0].fields as Array<Record<string, unknown>>)[0].validation as Record<string, unknown>).options = [{ credential_tag: "nested-tag-after" }];
    const serialized = JSON.stringify(diffSnapshots(left, right));
    for (const forbidden of [
      "endpoint",
      "encrypted_credential",
      "credential_iv",
      "credential_tag",
      "embedding",
      "content_text",
      "storage_path",
      "document",
      "vector",
      "secret-before",
      "before.invalid",
      "nested-secret",
      "nested-tag",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("does not mutate either snapshot", () => {
    const left = snapshot("before");
    const right = snapshot("after");
    const leftBefore = structuredClone(left);
    const rightBefore = structuredClone(right);
    diffSnapshots(left, right);
    expect(left).toEqual(leftBefore);
    expect(right).toEqual(rightBefore);
  });
});
