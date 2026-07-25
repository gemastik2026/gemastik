import { describe, expect, it } from "vitest";
import {
  createNewSkillEditorState,
  parseSkillCreationSource,
} from "@/lib/skills/editor-state";
import { parseSkillMarkdown } from "@/lib/skills/skill-md";

describe("new Skill editor state", () => {
  it.each([
    ["manual", "manual"],
    ["ai", "ai"],
    ["upload", "upload"],
    [undefined, "manual"],
    ["unknown", "manual"],
  ] as const)("maps mode %s to source %s", (mode, source) => {
    expect(parseSkillCreationSource(mode)).toBe(source);
  });

  it("creates a valid unsaved SKILL.md with the current agent lock", () => {
    const state = createNewSkillEditorState({
      agentId: "00000000-0000-4000-8000-000000000003",
      lockVersion: 7,
      source: "upload",
    });

    expect(state).toMatchObject({
      mode: "create",
      source: "upload",
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: null,
      packageId: null,
      packageRevisionId: null,
      expectedLockVersion: 7,
      activePath: "SKILL.md",
      dirty: false,
    });
    expect(parseSkillMarkdown(state.files[0].text!)).toMatchObject({
      frontmatter: { name: "skill-baru" },
    });
  });
});
