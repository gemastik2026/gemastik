import { createManualSkillMarkdown } from "./skill-md";
import { sha256 } from "./checksum";
import type { SkillPackageFile, SkillStudioState, SkillWorkingFile } from "./types";
import type { CreatorWorkspaceSnapshot } from "@/lib/skill-creator/workspace-contracts";

export type SkillStudioAction =
  | { type: "SET_FILES"; files: SkillWorkingFile[] }
  | { type: "SET_SELECTED_PATH"; path: string }
  | { type: "UPDATE_FILE"; path: string; text: string }
  | { type: "SET_VALIDATION"; validation: SkillStudioState["validation"] }
  | { type: "SET_DIRTY"; dirty: boolean }
  | { type: "SET_OWNER_REQUEST"; ownerRequest: SkillStudioState["ownerRequest"] }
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

    case "SET_OWNER_REQUEST":
      return { ...state, ownerRequest: action.ownerRequest, dirty: true };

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
    ownerRequest: { kind: "platform" },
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

/**
 * Convert the server-owned Creator snapshot into the editor projection.
 * Checkpoint bytes remain server-owned; the editor only receives the
 * verified public metadata and content needed to render the draft.
 */
export function creatorSnapshotToStudioState(input: {
  snapshot: CreatorWorkspaceSnapshot;
  sessionId: string;
  skillId: string | null;
  lockVersion: number | null;
  publicationStatus?: SkillStudioState["publicationStatus"];
  archivedAt?: string | null;
}): SkillStudioState {
  return {
    skillId: input.skillId,
    lockVersion: input.lockVersion,
    publicationStatus: input.publicationStatus ?? "unpublished",
    archivedAt: input.archivedAt ?? null,
    files: input.snapshot.files.map((file) => ({
      id: file.id,
      path: file.path,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
      checksum: file.checksum,
      isText: file.isText,
      text: file.text,
      stagedFileToken: null,
      origin: { kind: "workspace", sessionId: input.sessionId, checksum: file.checksum },
    })),
    selectedPath: input.snapshot.files.some((file) => file.path === "SKILL.md")
      ? "SKILL.md"
      : (input.snapshot.files[0]?.path ?? "SKILL.md"),
    validation: null,
    dirty: false,
  };
}
