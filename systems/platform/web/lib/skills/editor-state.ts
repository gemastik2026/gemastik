import { createManualSkillMarkdown } from "./skill-md";
import { sha256 } from "./checksum";
import type { SkillStudioState, SkillWorkingFile } from "./types";

export type SkillStudioAction =
  | { type: "SET_FILES"; files: SkillWorkingFile[] }
  | { type: "SET_SELECTED_PATH"; path: string }
  | { type: "UPDATE_FILE"; path: string; text: string }
  | { type: "SET_VALIDATION"; validation: SkillStudioState["validation"] }
  | { type: "SET_PROPOSAL"; proposal: SkillStudioState["pendingProposal"] }
  | { type: "ACCEPT_OPERATION"; operationId: string }
  | { type: "REJECT_OPERATION"; operationId: string }
  | { type: "SET_DIRTY"; dirty: boolean }
  | { type: "RESET_PROPOSAL" }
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

    case "SET_PROPOSAL":
      return {
        ...state,
        pendingProposal: action.proposal,
        acceptedOperationIds: [],
        rejectedOperationIds: [],
      };

    case "ACCEPT_OPERATION": {
      const accepted = state.acceptedOperationIds.includes(action.operationId)
        ? state.acceptedOperationIds.filter((id) => id !== action.operationId)
        : [...state.acceptedOperationIds, action.operationId];
      return {
        ...state,
        acceptedOperationIds: accepted,
        rejectedOperationIds: state.rejectedOperationIds.filter(
          (id) => id !== action.operationId,
        ),
      };
    }

    case "REJECT_OPERATION": {
      const rejected = state.rejectedOperationIds.includes(action.operationId)
        ? state.rejectedOperationIds.filter((id) => id !== action.operationId)
        : [...state.rejectedOperationIds, action.operationId];
      return {
        ...state,
        rejectedOperationIds: rejected,
        acceptedOperationIds: state.acceptedOperationIds.filter(
          (id) => id !== action.operationId,
        ),
      };
    }

    case "SET_DIRTY":
      return { ...state, dirty: action.dirty };

    case "RESET_PROPOSAL":
      return {
        ...state,
        pendingProposal: null,
        acceptedOperationIds: [],
        rejectedOperationIds: [],
      };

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
    pendingProposal: null,
    acceptedOperationIds: [],
    rejectedOperationIds: [],
    dirty: false,
  };
}
