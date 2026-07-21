import { describe, expect, it } from "vitest";
import { buildAgentSnapshot } from "@/lib/agents/snapshot";
import { validDraft } from "./agent-schema.test";

describe("buildAgentSnapshot", () => {
  it("creates an immutable, secret-free version snapshot", () => {
    const snapshot = buildAgentSnapshot(validDraft);

    expect(snapshot.model).toBe("qwen3:14b");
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
});
