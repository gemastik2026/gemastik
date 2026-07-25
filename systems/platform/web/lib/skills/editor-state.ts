import { createManualSkillMarkdown } from "./skill-md";
import { sha256 } from "./checksum";
import type { SkillEditorState, SkillPackageSource } from "./types";

export function parseSkillCreationSource(mode: string | undefined): SkillPackageSource {
  return mode === "ai" || mode === "upload" ? mode : "manual";
}

export function createNewSkillEditorState(input: {
  agentId: string;
  lockVersion: number;
  source: SkillPackageSource;
}): SkillEditorState {
  const text = createManualSkillMarkdown("skill-baru");
  const bytes = new TextEncoder().encode(text);

  return {
    mode: "create",
    source: input.source,
    agentId: input.agentId,
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: input.lockVersion,
    activePath: "SKILL.md",
    files: [{
      id: crypto.randomUUID(),
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      isText: true,
      text,
      stagedFileToken: null,
    }],
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
}
