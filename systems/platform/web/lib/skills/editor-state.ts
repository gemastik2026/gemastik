import { createManualSkillMarkdown } from "./skill-md";
import { sha256 } from "./checksum";
import type { SkillPackageFile, SkillStudioState, SkillWorkingFile } from "./types";

export type SkillStudioAction =
  | { type: "SET_FILES"; files: SkillWorkingFile[] }
  | { type: "SET_SELECTED_PATH"; path: string }
  | { type: "UPDATE_FILE"; path: string; text: string }
  | { type: "SET_VALIDATION"; validation: SkillStudioState["validation"] }
  | { type: "SET_DIRTY"; dirty: boolean }
  | { type: "LOAD_STATE"; state: SkillStudioState };

export function skillStudioReducer(
  state: SkillStudioState,
  action: SkillStudioAction,
): SkillStudioState {
  switch (action.type) {
    case "SET_FILES":
      return { ...state, files: action.files, dirty: true };

    case "SET_SELECTED_PATH":
      return { ...state, selectedPath: action.path };

    case "UPDATE_FILE": {
      const files = state.files.map((f) =>
        f.path === action.path ? { ...f, text: action.text } : f,
      );
      return { ...state, files, validation: null, dirty: true };
    }

    case "SET_VALIDATION":
      return { ...state, validation: action.validation };

    case "SET_DIRTY":
      return { ...state, dirty: action.dirty };

    case "LOAD_STATE":
      return action.state;

    default:
      return state;
  }
}

export function createInitialSkillStudioState(input: {
  agentId: string;
  lockVersion: number;
}): SkillStudioState {
  const text = createManualSkillMarkdown("skill-baru");
  const bytes = new TextEncoder().encode(text);
  const file: SkillWorkingFile = {
    id: crypto.randomUUID(),
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
    origin: { kind: "inline" },
  };
  return {
    skillId: null,
    lockVersion: input.lockVersion,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [file],
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
  };
}

export function toStudioState(loaded: {
  skillId: string | null;
  expectedLockVersion: number;
  publicationStatus: SkillStudioState["publicationStatus"];
  archivedAt: string | null;
  files: SkillPackageFile[];
  activePath: string;
  validation: SkillStudioState["validation"];
}): SkillStudioState {
  return {
    skillId: loaded.skillId,
    lockVersion: loaded.expectedLockVersion,
    publicationStatus: loaded.publicationStatus,
    archivedAt: loaded.archivedAt,
    files: loaded.files.map((f) => ({
      ...f,
      origin: { kind: "stored" as const, fileId: f.id, checksum: f.checksum },
    })),
    selectedPath: loaded.activePath,
    validation: loaded.validation,
    dirty: false,
  };
}
