import { describe, expect, it } from "vitest";
import {
  createField,
  createSkill,
  duplicateField,
  moveFields,
  moveSkills,
} from "@/lib/agents/draft-operations";
import { validDraft } from "./agent-schema.test";

describe("agent draft item lifecycle", () => {
  it("adds valid skill and field drafts with fresh UUIDs", () => {
    const skill = createSkill(2);
    const field = createField(3);
    expect(new Set([skill.id, field.id]).size).toBe(2);
    expect(skill).toMatchObject({ name: "Skill baru", sortOrder: 2, fields: [] });
    expect(field).toMatchObject({ fieldKey: "field_baru", label: "Field baru", sortOrder: 3 });
  });

  it("duplicates fields without reusing draft IDs", () => {
    expect(duplicateField(validDraft.skills[0].fields[0], 3)).toMatchObject({
      label: "Nama lengkap (salinan)",
      sortOrder: 3,
    });
  });

  it("moves items and rewrites contiguous sortOrder values", () => {
    const skillA = validDraft.skills[0];
    const skillB = {
      ...validDraft.skills[0],
      id: crypto.randomUUID(),
      name: "Layanan PPID (salinan)",
      sortOrder: 2,
    };
    expect(moveSkills([skillA, skillB], 1, 0).map((item) => [item.name, item.sortOrder])).toEqual([
      ["Layanan PPID (salinan)", 1],
      ["Layanan PPID", 2],
    ]);
    expect(
      moveFields([skillA.fields[0], duplicateField(skillA.fields[0], 2)], 0, 1).map(
        (item) => item.sortOrder,
      ),
    ).toEqual([1, 2]);
  });
});
