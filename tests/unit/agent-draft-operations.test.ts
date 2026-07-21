import { describe, expect, it } from "vitest";
import {
  createField,
  createScenario,
  createSkill,
  duplicateField,
  duplicateScenario,
  duplicateSkill,
  moveFields,
  moveScenarios,
  moveSkills,
} from "@/lib/agents/draft-operations";
import { validDraft } from "./agent-schema.test";

describe("agent draft item lifecycle", () => {
  it("adds valid skill, field, and scenario drafts with fresh UUIDs", () => {
    const skill = createSkill(2);
    const field = createField(3);
    const scenario = createScenario(4);
    expect(new Set([skill.id, field.id, scenario.id]).size).toBe(3);
    expect(skill).toMatchObject({ name: "Keahlian baru", sortOrder: 2, fields: [] });
    expect(field).toMatchObject({ fieldKey: "field_baru", label: "Field baru", sortOrder: 3 });
    expect(scenario).toMatchObject({ name: "Skenario baru", sortOrder: 4, assertions: { expectedStatus: "passed" } });
  });

  it("duplicates a skill and every child field with fresh UUIDs", () => {
    const copy = duplicateSkill(validDraft.skills[0], 2);
    expect(copy).toMatchObject({ name: "Layanan PPID (salinan)", sortOrder: 2 });
    expect(copy.id).not.toBe(validDraft.skills[0].id);
    expect(copy.fields[0].id).not.toBe(validDraft.skills[0].fields[0].id);
    expect(copy.knowledge).toEqual(validDraft.skills[0].knowledge);
    expect(copy.tools).toEqual(validDraft.skills[0].tools);
  });

  it("duplicates fields and scenarios without reusing draft IDs", () => {
    expect(duplicateField(validDraft.skills[0].fields[0], 3)).toMatchObject({ label: "Nama lengkap (salinan)", sortOrder: 3 });
    const scenario = duplicateScenario(validDraft.scenarios[0], 2);
    expect(scenario.id).not.toBe(validDraft.scenarios[0].id);
    expect(scenario).toMatchObject({ name: "Permintaan informasi (salinan)", sortOrder: 2 });
  });

  it("moves items and rewrites contiguous sortOrder values", () => {
    const skillA = validDraft.skills[0];
    const skillB = duplicateSkill(skillA, 2);
    expect(moveSkills([skillA, skillB], 1, 0).map((item) => [item.name, item.sortOrder])).toEqual([
      ["Layanan PPID (salinan)", 1],
      ["Layanan PPID", 2],
    ]);
    expect(moveFields([skillA.fields[0], duplicateField(skillA.fields[0], 2)], 0, 1).map((item) => item.sortOrder)).toEqual([1, 2]);
    expect(moveScenarios([validDraft.scenarios[0], duplicateScenario(validDraft.scenarios[0], 2)], 1, 0).map((item) => item.sortOrder)).toEqual([1, 2]);
  });
});
