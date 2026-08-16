import { describe, expect, it } from "vitest";
import { creatorSnapshotToStudioState, skillStudioReducer } from "@/lib/skills/editor-state";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import type { SkillStudioState, SkillWorkingFile } from "@/lib/skills/types";
import type { CreatorWorkspaceSnapshot } from "@/lib/skill-creator/workspace-contracts";

const BASE_STATE: SkillStudioState = {
  skillId: null,
  lockVersion: 1,
  publicationStatus: "unpublished",
  archivedAt: null,
  files: [{
    id: "f1",
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: 10,
    checksum: "a".repeat(64),
    isText: true,
    text: "---\nname: test\ndescription: Test\n---\nBody",
    stagedFileToken: null,
    origin: { kind: "inline" },
  }],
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
    const state = { ...BASE_STATE, validation: { status: "invalid" as const, errors: [{ code: "E", message: "M", path: null }], warnings: [] } };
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
    const validation = { status: "warning" as const, errors: [], warnings: [{ code: "W", message: "Warning", path: null }] };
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

  it("projects a verified Creator snapshot with workspace origins", () => {
    const snapshot: CreatorWorkspaceSnapshot = {
      workspaceVersion: 4,
      rootChecksum: "b".repeat(64),
      files: [{
        id: "00000000-0000-4000-8000-000000000011",
        path: "SKILL.md",
        mimeType: "text/markdown",
        byteSize: 4,
        checksum: "c".repeat(64),
        isText: true,
        text: "body",
        contentBase64: null,
      }],
    };
    const state = creatorSnapshotToStudioState({
      snapshot,
      sessionId: "creator-session-test-0001",
      skillId: null,
      lockVersion: 2,
    });

    expect(state.files[0]?.origin).toEqual({
      kind: "workspace",
      sessionId: "creator-session-test-0001",
      checksum: "c".repeat(64),
    });
    expect(state.files[0]?.text).toBe("body");
    expect(state.dirty).toBe(false);
  });
});
