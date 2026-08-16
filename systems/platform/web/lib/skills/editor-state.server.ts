import "server-only";

import { sha256 } from "./checksum";
import { createManualOpenAiYaml, createManualSkillMarkdown } from "./skill-md";
import type { SkillStudioState, SkillWorkingFile } from "./types";

export function createInitialSkillStudioState(input: {
  agentId: string;
  lockVersion: number;
}): SkillStudioState {
  const skillMarkdown = createManualSkillMarkdown("skill-baru");
  const openaiYaml = createManualOpenAiYaml("skill-baru");
  const makeFile = (path: string, mimeType: string, text: string): SkillWorkingFile => {
    const bytes = new TextEncoder().encode(text);
    return {
      id: crypto.randomUUID(),
      path,
      mimeType,
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      isText: true,
      text,
      stagedFileToken: null,
      origin: { kind: "inline" },
    };
  };
  return {
    skillId: null,
    lockVersion: input.lockVersion,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [
      makeFile("SKILL.md", "text/markdown", skillMarkdown),
      makeFile("agents/openai.yaml", "application/yaml", openaiYaml),
    ],
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
    ownerRequest: { kind: "platform" },
  };
}
