export type SkillPackageSource =
  "manual" | "ai" | "import" | "duplicate" | "evaluation" | "migration";
type SkillValidationStatus = "valid" | "warning" | "invalid";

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

type SkillCommitSuccess = {
  status: "success";
  skillId: string;
  packageId: string;
  revisionId: string;
  lockVersion: number;
  rootChecksum: string;
};

type SkillCommitConflict = {
  status: "conflict";
  message: string;
};

type SkillCommitFailure = {
  status: "validation" | "unavailable";
  message: string;
  validation?: SkillValidationResult | undefined;
};

export type SkillCommitResult = SkillCommitSuccess | SkillCommitConflict | SkillCommitFailure;

export type SkillPublicationStatus = "published" | "unpublished";
export type SkillSummary = {
  id: string;
  agentId: string;
  name: string;
  description: string;
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
  activePackageRevisionId: string;
  lockVersion: number;
  updatedAt: string;
  owner: {
    ownerScope: "platform" | "institution";
    institutionId: string | null;
    institutionSlug: string | null;
    institutionName: string | null;
    institutionStatus: "active" | "inactive" | null;
  };
};

export type SkillExportFormat = "skill" | "zip";
