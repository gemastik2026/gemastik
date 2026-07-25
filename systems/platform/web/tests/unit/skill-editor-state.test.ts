import { describe, expect, it } from "vitest";
import { skillStudioReducer, createInitialSkillStudioState } from "@/lib/skills/editor-state";
import type { SkillStudioState, SkillWorkingFile } from "@/lib/skills/types";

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
  pendingProposal: null,
  acceptedOperationIds: [],
  rejectedOperationIds: [],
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

  it("SET_PROPOSAL stores proposal", () => {
    const proposal = { operations: [{ id: "o1", kind: "update" as const, path: "SKILL.md", before: "old", after: "new" }] };
    const next = skillStudioReducer(BASE_STATE, { type: "SET_PROPOSAL", proposal });
    expect(next.pendingProposal).toEqual(proposal);
  });

  it("ACCEPT_OPERATION adds to accepted list and clears rejected", () => {
    const state = {
      ...BASE_STATE,
      pendingProposal: {
        operations: [
          { id: "o1", kind: "update" as const, path: "SKILL.md", before: "old", after: "new" },
        ],
      },
    };
    const next = skillStudioReducer(state, { type: "ACCEPT_OPERATION", operationId: "o1" });
    expect(next.acceptedOperationIds).toEqual(["o1"]);
  });

  it("REJECT_OPERATION adds to rejected list and clears accepted", () => {
    const state = {
      ...BASE_STATE,
      pendingProposal: {
        operations: [
          { id: "o1", kind: "update" as const, path: "SKILL.md", before: "old", after: "new" },
        ],
      },
    };
    const next = skillStudioReducer(state, { type: "REJECT_OPERATION", operationId: "o1" });
    expect(next.rejectedOperationIds).toEqual(["o1"]);
  });

  it("SET_DIRTY updates dirty flag", () => {
    const next = skillStudioReducer(BASE_STATE, { type: "SET_DIRTY", dirty: true });
    expect(next.dirty).toBe(true);
  });

  it("RESET_PROPOSAL clears proposal and accept/reject lists", () => {
    const state = {
      ...BASE_STATE,
      pendingProposal: { operations: [] },
      acceptedOperationIds: ["o1"],
      rejectedOperationIds: ["o2"],
    };
    const next = skillStudioReducer(state, { type: "RESET_PROPOSAL" });
    expect(next.pendingProposal).toBeNull();
    expect(next.acceptedOperationIds).toEqual([]);
    expect(next.rejectedOperationIds).toEqual([]);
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
      pendingProposal: null,
      acceptedOperationIds: [],
      rejectedOperationIds: [],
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
    expect(state.files.length).toBe(1);
    expect(state.files[0].path).toBe("SKILL.md");
    expect(state.files[0].origin).toEqual({ kind: "inline" });
    expect(state.dirty).toBe(false);
    expect(state.validation).toBeNull();
  });
});
