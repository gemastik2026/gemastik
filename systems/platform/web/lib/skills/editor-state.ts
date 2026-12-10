import { createManualOpenAiYaml } from "./skill-md";
import type { SkillPackageFile, SkillStudioState, SkillWorkingFile } from "./types";

const FRONTMATTER_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/;

function frontmatterName(markdown: string): string | null {
  const block = FRONTMATTER_BLOCK.exec(markdown.replace(/^\uFEFF/, ""));
  if (!block) return null;
  const match = /^name:\s*(.+?)\s*$/m.exec(block[1]);
  if (!match) return null;
  const value = match[1].replace(/^["']|["']$/g, "").trim();
  return value || null;
}

// The manual editor seeds agents/openai.yaml from the SKILL.md name. When the
// user renames the Skill in SKILL.md, the untouched generated metadata must
// follow, otherwise the package fails validation with an unrelated
// default_prompt mismatch. Customized metadata is left alone.
function syncGeneratedOpenAiMetadata(
  files: SkillWorkingFile[],
  previousMarkdown: string | null,
  nextMarkdown: string,
): SkillWorkingFile[] {
  if (previousMarkdown === null) return files;
  const previousName = frontmatterName(previousMarkdown);
  const nextName = frontmatterName(nextMarkdown);
  if (!previousName || !nextName || previousName === nextName) return files;
  let previousYaml: string;
  let nextYaml: string;
  try {
    previousYaml = createManualOpenAiYaml(previousName);
    nextYaml = createManualOpenAiYaml(nextName);
  } catch {
    return files;
  }
  return files.map((file) =>
    file.path === "agents/openai.yaml" && file.text === previousYaml
      ? { ...file, text: nextYaml }
      : file,
  );
}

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
      const previous = state.files.find((f) => f.path === action.path);
      let files = state.files.map((f) =>
        f.path === action.path ? { ...f, text: action.text } : f,
      );
      if (action.path === "SKILL.md") {
        files = syncGeneratedOpenAiMetadata(
          files,
          previous?.isText ? previous.text : null,
          action.text,
        );
      }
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
