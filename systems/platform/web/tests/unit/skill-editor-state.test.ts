import { describe, expect, it } from "vitest";
import { skillStudioReducer } from "@/lib/skills/editor-state";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import type { SkillStudioState } from "@/lib/skills/types";

const BASE_STATE: SkillStudioState = {
  skillId: null,
  lockVersion: 1,
  publicationStatus: "unpublished",
  archivedAt: null,
  files: [
    {
      id: "f1",
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: 10,
      checksum: "a".repeat(64),
      isText: true,
      text: "---\nname: test\ndescription: Test\n---\nBody",
      stagedFileToken: null,
      origin: { kind: "inline" },
    },
  ],
  selectedPath: "SKILL.md",
  validation: null,
  dirty: false,
};

describe("skillStudioReducer", () => {
  it("SET_FILES replaces files and marks dirty", () => {
    const next = skillStudioReducer(BASE_STATE, {
      type: "SET_FILES",
      files: [{ ...BASE_STATE.files[0], text: "updated" }],
    });
    expect(next.files[0].text).toBe("updated");
    expect(next.dirty).toBe(true);
  });

  it("SET_SELECTED_PATH updates selected path", () => {
    const next = skillStudioReducer(BASE_STATE, {
      type: "SET_SELECTED_PATH",
      path: "other.md",
    });
    expect(next.selectedPath).toBe("other.md");
  });

  it("UPDATE_FILE updates file text and clears stale validation", () => {
    const state = {
      ...BASE_STATE,
      validation: {
        status: "invalid" as const,
        errors: [{ code: "E", message: "M", path: null }],
        warnings: [],
      },
    };
    const next = skillStudioReducer(state, {
      type: "UPDATE_FILE",
      path: "SKILL.md",
      text: "---\nname: test\ndescription: Updated\n---\nBody",
    });
    expect(next.files[0].text).toBe("---\nname: test\ndescription: Updated\n---\nBody");
    expect(next.validation).toBeNull();
    expect(next.dirty).toBe(true);
  });

  it("SET_VALIDATION stores validation result", () => {
    const validation = {
      status: "warning" as const,
      errors: [],
      warnings: [{ code: "W", message: "Warning", path: null }],
    };
    const next = skillStudioReducer(BASE_STATE, { type: "SET_VALIDATION", validation });
    expect(next.validation).toEqual(validation);
  });

  it("SET_DIRTY updates dirty flag", () => {
    const next = skillStudioReducer(BASE_STATE, { type: "SET_DIRTY", dirty: true });
    expect(next.dirty).toBe(true);
  });

  it("LOAD_STATE replaces entire state", () => {
    const newState: SkillStudioState = {
      skillId: "sid-1",
      lockVersion: 5,
      publicationStatus: "published",
      archivedAt: null,
      files: [],
      selectedPath: "",
      validation: null,
      dirty: false,
    };
    const next = skillStudioReducer(BASE_STATE, { type: "LOAD_STATE", state: newState });
    expect(next).toEqual(newState);
  });

  it("createInitialSkillStudioState creates valid initial state", () => {
    const state = createInitialSkillStudioState({
      agentId: "a1",
      lockVersion: 1,
    });
    expect(state.skillId).toBeNull();
    expect(state.lockVersion).toBe(1);
    expect(state.files.length).toBe(2);
    expect(state.files[0].path).toBe("SKILL.md");
    expect(state.files[1].path).toBe("agents/openai.yaml");
    expect(state.files[0].origin).toEqual({ kind: "inline" });
    expect(state.dirty).toBe(false);
    expect(state.validation).toBeNull();
  });

  it("keeps generated agents/openai.yaml in sync when the SKILL.md name changes", () => {
    const state = createInitialSkillStudioState({ agentId: "a1", lockVersion: 1 });
    const renamed = state.files[0].text!.replace("name: skill-baru", "name: qa-skill-20261210");
    const next = skillStudioReducer(state, {
      type: "UPDATE_FILE",
      path: "SKILL.md",
      text: renamed,
    });
    const yaml = next.files.find((file) => file.path === "agents/openai.yaml");
    expect(yaml?.text).toContain("$qa-skill-20261210");
  });

  it("leaves customized agents/openai.yaml untouched", () => {
    const state = createInitialSkillStudioState({ agentId: "a1", lockVersion: 1 });
    const customized = "interface:\n  display_name: Custom\n  default_prompt: Gunakan $custom\n";
    const withCustom = {
      ...state,
      files: state.files.map((file) =>
        file.path === "agents/openai.yaml" ? { ...file, text: customized } : file,
      ),
    };
    const next = skillStudioReducer(withCustom, {
      type: "UPDATE_FILE",
      path: "SKILL.md",
      text: state.files[0].text!.replace("name: skill-baru", "name: qa-lain"),
    });
    expect(next.files.find((file) => file.path === "agents/openai.yaml")?.text).toBe(customized);
  });
});
