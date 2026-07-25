import { describe, expect, it } from "vitest";
import { buildAgentSnapshot } from "@/lib/agents/snapshot";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { validDraft } from "./agent-schema.test";

describe("buildAgentSnapshot", () => {
  it("creates an immutable, secret-free version snapshot", () => {
    const snapshot = buildAgentSnapshot(validDraft);

    expect(snapshot.model).toBe(GENERATION_MODEL);
    expect(JSON.stringify(snapshot)).not.toMatch(/token|credential|endpoint|vector|documentContent/i);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it("orders structured values deterministically without changing the draft", () => {
    const snapshot = buildAgentSnapshot({
      ...validDraft,
      skills: [{ ...validDraft.skills[0], sortOrder: 2 }, { ...validDraft.skills[0], id: "00000000-0000-4000-8000-000000000017", name: "Layanan umum", sortOrder: 1 }],
    });

    expect(snapshot.skills.map((skill) => skill.name)).toEqual(["Layanan umum", "Layanan PPID"]);
    expect(validDraft.skills).toHaveLength(1);
  });

  it("produces schema version 5 snapshot", () => {
    const snapshot = buildAgentSnapshot(validDraft);
    expect(snapshot.schemaVersion).toBe(5);
  });

  it("snapshot includes v2 runtime config with safe defaults", () => {
    const snapshot = buildAgentSnapshot(validDraft);

    expect(snapshot).toHaveProperty("runtime");
    expect(snapshot.runtime.accessPolicies).toEqual([]);
    expect(snapshot.runtime.documentPolicy.uploadMode).toBe("disabled");
  });

  it("snapshot includes v5 documentPolicies as empty array", () => {
    const snapshot = buildAgentSnapshot(validDraft);
    expect(snapshot.runtime.documentPolicies).toEqual([]);
  });

  it("snapshot has no secret-bearing keys in serialized form", () => {
    const snapshot = buildAgentSnapshot(validDraft);
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toMatch(/token|credential|endpoint|documentContent|vector/i);
  });
});
