export const SKILL_ENTRYPOINT = "SKILL.md" as const;

export type SkillPackageSource = "manual" | "ai" | "upload";
export type SkillValidationStatus = "valid" | "warning" | "invalid";

export type SkillPackageFile = {
  id: string;
  path: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  isText: boolean;
  text: string | null;
  stagedFileToken: string | null;
};

export type SkillPackage = {
  files: SkillPackageFile[];
  rootChecksum: string;
  specFlavor: "openai" | "anthropic" | "generic";
  validation: SkillValidationResult;
};

export type SkillValidationIssue = {
  code: string;
  message: string;
  path: string | null;
};

export type SkillValidationResult = {
  status: SkillValidationStatus;
  errors: SkillValidationIssue[];
  warnings: SkillValidationIssue[];
};

export type SkillMarkdownDocument = {
  frontmatter: Record<string, unknown> & {
    name: string;
    description: string;
  };
  body: string;
};

export type SkillProjection = {
  name: string;
  description: string;
  instructions: string;
};

export type SkillEditorState = {
  mode: "create" | "edit";
  source: SkillPackageSource;
  agentId: string;
  skillId: string | null;
  packageId: string | null;
  packageRevisionId: string | null;
  stagedUploadId: string | null;
  expectedLockVersion: number;
  activePath: string;
  files: SkillPackageFile[];
  validation: SkillValidationResult;
  dirty: boolean;
};

export type SkillCommitSuccess = {
  status: "success";
  skillId: string;
  packageId: string;
  revisionId: string;
  lockVersion: number;
  rootChecksum: string;
};

export type SkillCommitConflict = {
  status: "conflict";
  message: string;
};

export type SkillCommitFailure = {
  status: "validation" | "unavailable";
  message: string;
  validation?: SkillValidationResult;
};

export type SkillCommitResult =
  | SkillCommitSuccess
  | SkillCommitConflict
  | SkillCommitFailure;
