import { describe, expect, it } from "vitest";
import {
  createGovSkillRegistry,
  parseExplicitSkillMention,
  type SkillActivationState,
} from "@/lib/gov-agent/skill-runtime";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(skills: Partial<LiveGovAgent["skills"][number]>[]): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Agen",
    description: "",
    instructions: "",
    fallbackMessage: "",
    accessPolicies: [],
    documentPolicies: [],
    skills: skills.map((skill, index) => ({
      id: `00000000-0000-4000-8000-00000000000${index + 1}`,
      name: `skill-${index + 1}`,
      description: `Deskripsi ${index + 1}`,
      instructions: `Instruksi ${index + 1}`,
      fields: [],
      packageRevisionId: `00000000-0000-4000-8000-10000000000${index + 1}`,
      sortOrder: index,
      ...skill,
    })),
    knowledge: [],
    tools: [],
    mcpEndpoints: [],
  };
}

describe("Gov Skill runtime registry", () => {
  it("resolves institution collisions, sorts deterministically, and omits oversized bodies", () => {
    const registry = createGovSkillRegistry(
      live([
        {
          id: "00000000-0000-4000-8000-000000000010",
          name: "same-name",
          ownerScope: "platform",
          sortOrder: 1,
        },
        {
          id: "00000000-0000-4000-8000-000000000011",
          name: "same-name",
          ownerScope: "institution",
          institutionId: "inst-1",
          sortOrder: 4,
        },
        {
          id: "00000000-0000-4000-8000-000000000012",
          name: "too-large",
          instructions: "x".repeat(65 * 1024),
          sortOrder: 0,
        },
        { id: "00000000-0000-4000-8000-000000000013", name: "z-last", sortOrder: 9 },
      ]),
    );

    expect(registry.catalog.map((entry) => entry.name)).toEqual(["same-name", "z-last"]);
    expect(registry.catalog[0]?.skillId).toBe("00000000-0000-4000-8000-000000000011");
    expect(registry.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SKILL_NAME_COLLISION" }),
    );
    expect(registry.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SKILL_BODY_OMITTED" }),
    );
  });

  it("activates only canonical leading-token mentions and reconciles withdrawn or replaced revisions", () => {
    expect(parseExplicitSkillMention("  $skill-one bantu saya")).toBe("skill-one");
    expect(parseExplicitSkillMention("/skill-one")).toBe("skill-one");
    expect(parseExplicitSkillMention("tolong $skill-one")).toBeNull();
    expect(parseExplicitSkillMention("$skill_one")).toBeNull();

    const registry = createGovSkillRegistry(live([{ name: "skill-one" }]));
    const result = registry.activate("skill-one", 7);
    expect(result.kind).toBe("activated");
    if (result.kind === "activated") {
      expect(result.wrapper).toContain("<skill_content>");
      expect(result.wrapper).toContain("skill://");
      expect(result.wrapper).not.toContain("storageKey");
    }
    expect(registry.activate("skill-one", 7).kind).toBe("already_active");

    const state: SkillActivationState = {
      schemaVersion: 1,
      activations: [
        { skillId: registry.catalog[0].skillId, revisionId: "old-revision", activatedAtVersion: 1 },
      ],
    };
    const reconciled = registry.reconcile(state, 8);
    expect(reconciled.activations).toEqual([]);
  });
});
