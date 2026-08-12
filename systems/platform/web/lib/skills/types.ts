export const SKILL_ENTRYPOINT = "SKILL.md" as const;

import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import type { PlatformOwnerRequest } from "@/lib/resources/owner-target";

export type {
  ManagementActorContext,
  ResourceOwnerFilter,
  ResourceOwnerSummary,
} from "@/lib/resources/management-context";
export type {
  ResourceOwnerScope,
  ResourceScope,
  ScopeColumns,
  SkillMutationContext,
} from "@/lib/resources/scope";

export type SkillPackageSource = "manual" | "ai" | "import" | "duplicate" | "evaluation" | "migration";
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

export type StoredSkillRevision = {
  skillId: string;
  packageId: string;
  revisionId: string;
  rootChecksum: string;
  source: SkillPackageSource;
  specFlavor: "openai" | "anthropic" | "generic";
  validation: SkillValidationResult;
  files: Array<SkillPackageFile & { storageKey: string }>;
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

export type SkillStudioState = {
  skillId: string | null;
  lockVersion: number | null;
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
  files: SkillWorkingFile[];
  selectedPath: string;
  validation: SkillValidationResult | null;
  dirty: boolean;
  ownerRequest?: PlatformOwnerRequest;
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

export type SkillPublicationStatus = "published" | "unpublished";
export type SkillCollectionFilter = "all" | "published" | "unpublished" | "archived";

export type SkillSystemRole = "skill_creator_workflow";

export type SkillLifecycleState = {
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
};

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
  systemRole: SkillSystemRole | null;
  owner: ResourceOwnerSummary;
};

export type SkillFileOrigin =
  | { kind: "stored"; fileId: string; checksum: string }
  | { kind: "inline" }
  | { kind: "workspace"; sessionId: string; checksum: string }
  | {
      kind: "import";
      importId: string;
      sourcePath: string;
      checksum: string;
    };

export type SkillWorkingFile = SkillPackageFile & {
  origin: SkillFileOrigin;
};

export type SkillProposalOperation = {
  id: string;
  kind: "create" | "update" | "delete";
  path: string;
  before: string | null;
  after: string | null;
};

export type SkillProposal = {
  operations: SkillProposalOperation[];
};

export type SkillImportPreview = {
  importId: string;
  kind: "entrypoint" | "package";
  files: SkillWorkingFile[];
  validation: SkillValidationResult;
  rootChecksum: string;
};

export type SkillExportFormat = "skill" | "zip";
