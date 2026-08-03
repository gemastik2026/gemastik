import "server-only";

import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import { createSupabaseSkillRepository, type SkillRepository } from "@/lib/skills/repository";
import type { SkillWorkingFile, StoredSkillRevision } from "@/lib/skills/types";
import { platformScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { checkAborted } from "./tools";

export const SKILL_CREATOR_SYSTEM_ROLE = "skill_creator_workflow" as const;

export type PinnedCreatorWorkflow = {
  skillId: string;
  revisionId: string;
  rootChecksum: string;
  instructions: string;
  files: SkillWorkingFile[];
};

export class CreatorWorkflowError extends Error {
  constructor(readonly code:
    | "CREATOR_WORKFLOW_MISSING"
    | "CREATOR_WORKFLOW_UNPUBLISHED"
    | "CREATOR_WORKFLOW_ARCHIVED"
    | "CREATOR_WORKFLOW_INVALID"
    | "CREATOR_WORKFLOW_REVISION_MISMATCH") {
    super(code);
  }
}

export type CreatorWorkflowRepository = Pick<SkillRepository, "loadRevision"> & {
  findSystemWorkflow(): Promise<{
    skillId: string;
    revisionId: string;
    publicationStatus: "published" | "unpublished";
    archivedAt: string | null;
  } | null>;
};

export type CreatorSessionRepository = CreatorWorkflowRepository &
  Pick<SkillRepository, "loadAgentContext" | "loadStudio" | "downloadObject">;

export type SystemWorkflowRow = {
  skillId: string;
  revisionId: string;
  publicationStatus: "published" | "unpublished";
  archivedAt: string | null;
};

function requireSystemWorkflow(
  system: SystemWorkflowRow | null,
): { skillId: string; revisionId: string } {
  if (!system) throw new CreatorWorkflowError("CREATOR_WORKFLOW_MISSING");
  if (system.publicationStatus !== "published") {
    throw new CreatorWorkflowError("CREATOR_WORKFLOW_UNPUBLISHED");
  }
  if (system.archivedAt !== null) {
    throw new CreatorWorkflowError("CREATOR_WORKFLOW_ARCHIVED");
  }
  return { skillId: system.skillId, revisionId: system.revisionId };
}

function projectRevision(revision: StoredSkillRevision): PinnedCreatorWorkflow {
  if (revision.validation.status !== "valid") {
    throw new CreatorWorkflowError("CREATOR_WORKFLOW_INVALID");
  }
  const skillMd = revision.files.filter((file) => file.path === "SKILL.md");
  if (skillMd.length !== 1 || !skillMd[0].isText || skillMd[0].text === null) {
    throw new CreatorWorkflowError("CREATOR_WORKFLOW_INVALID");
  }
  let instructions: string;
  try {
    instructions = projectSkillMarkdown(skillMd[0].text).instructions;
  } catch {
    throw new CreatorWorkflowError("CREATOR_WORKFLOW_INVALID");
  }
  return {
    skillId: revision.skillId,
    revisionId: revision.revisionId,
    rootChecksum: revision.rootChecksum,
    instructions,
    files: revision.files.map(({ storageKey: _storageKey, ...file }) => ({
      ...file,
      origin: { kind: "stored", fileId: file.id, checksum: file.checksum },
    })),
  };
}

async function loadSystemRevision(
  repository: CreatorWorkflowRepository,
  system: { skillId: string },
  revisionId: string,
  signal?: AbortSignal,
): Promise<PinnedCreatorWorkflow> {
  checkAborted(signal);
  const revision = await repository.loadRevision({
    scope: platformScope(),
    agentId: GLOBAL_AGENT_ID,
    skillId: system.skillId,
    revisionId,
  });
  checkAborted(signal);
  if (!revision || revision.skillId !== system.skillId) {
    throw new CreatorWorkflowError("CREATOR_WORKFLOW_REVISION_MISMATCH");
  }
  return projectRevision(revision);
}

export async function loadCurrentCreatorWorkflow(
  repository: CreatorWorkflowRepository,
  signal?: AbortSignal,
): Promise<PinnedCreatorWorkflow> {
  checkAborted(signal);
  const system = await repository.findSystemWorkflow();
  checkAborted(signal);
  const { skillId, revisionId } = requireSystemWorkflow(system);
  return loadSystemRevision(repository, { skillId }, revisionId, signal);
}

export async function loadPinnedCreatorWorkflow(
  repository: CreatorWorkflowRepository,
  revisionId: string,
  signal?: AbortSignal,
): Promise<PinnedCreatorWorkflow> {
  checkAborted(signal);
  const system = await repository.findSystemWorkflow();
  checkAborted(signal);
  const { skillId } = requireSystemWorkflow(system);
  return loadSystemRevision(repository, { skillId }, revisionId, signal);
}

export type CreatorPageBootstrapResult =
  | { status: "available"; workflowRevisionId: string }
  | { status: "unavailable"; code: string; message: string };

const CREATOR_WORKFLOW_SAFE_MESSAGES: Record<CreatorWorkflowError["code"], string> = {
  CREATOR_WORKFLOW_MISSING: "Workflow Creator belum tersedia.",
  CREATOR_WORKFLOW_UNPUBLISHED: "Workflow Creator belum dipublikasikan.",
  CREATOR_WORKFLOW_ARCHIVED: "Workflow Creator sedang diarsipkan.",
  CREATOR_WORKFLOW_INVALID: "Workflow Creator tidak valid.",
  CREATOR_WORKFLOW_REVISION_MISMATCH: "Workflow Creator tidak dapat dimuat.",
};

export type CreatorBootstrapRepository = SkillRepository & {
  findSystemWorkflow: CreatorWorkflowRepository["findSystemWorkflow"];
};

export function createCreatorBootstrapRepository(): CreatorBootstrapRepository {
  return {
    ...createSupabaseSkillRepository(),
    findSystemWorkflow: createAdminFindSystemWorkflow(),
  };
}

export async function loadCreatorPageBootstrap(
  pinnedRevisionId?: string,
): Promise<CreatorPageBootstrapResult> {
  const repository = createCreatorBootstrapRepository();
  try {
    const workflow = pinnedRevisionId === undefined
      ? await loadCurrentCreatorWorkflow(repository)
      : await loadPinnedCreatorWorkflow(repository, pinnedRevisionId);
    return { status: "available", workflowRevisionId: workflow.revisionId };
  } catch (error) {
    if (error instanceof CreatorWorkflowError) {
      return {
        status: "unavailable",
        code: error.code,
        message: CREATOR_WORKFLOW_SAFE_MESSAGES[error.code] ?? "Workflow Creator tidak dapat dimuat.",
      };
    }
    throw error;
  }
}

export async function loadCreatorAvailability(
  pinnedRevisionId?: string,
  unavailableMessage = "Workflow Creator tidak dapat dimuat saat ini.",
): Promise<CreatorPageBootstrapResult> {
  try {
    return await loadCreatorPageBootstrap(pinnedRevisionId);
  } catch {
    return {
      status: "unavailable",
      code: "CREATOR_WORKFLOW_BOOTSTRAP_FAILED",
      message: unavailableMessage,
    };
  }
}

export function createAdminFindSystemWorkflow(): CreatorWorkflowRepository["findSystemWorkflow"] {
  return async () => {
    const client = createAdminSupabase();
    const { data, error } = await client
      .from("skills")
      .select("id, package_revision_id, publication_status, archived_at")
      .eq("system_role", SKILL_CREATOR_SYSTEM_ROLE)
      .eq("owner_scope", "platform")
      .is("institution_id", null)
      .eq("agent_id", GLOBAL_AGENT_ID)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      skillId: data.id,
      revisionId: data.package_revision_id,
      publicationStatus: (data.publication_status ?? "unpublished") as "published" | "unpublished",
      archivedAt: data.archived_at,
    };
  };
}
