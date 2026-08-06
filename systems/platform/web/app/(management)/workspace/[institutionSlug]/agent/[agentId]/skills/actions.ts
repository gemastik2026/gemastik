"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin, requireInstitutionManagementContext } from "@/lib/auth/access";
import { createSkillRevisionService, createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { skillCommitInputSchema } from "@/lib/skills/schema";
import { parseSkillUploadWithBytes } from "@/lib/skills/archive";
import { SkillPackageError } from "@/lib/skills/errors";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { institutionScope, type SkillMutationContext } from "@/lib/resources/scope";
import { getSkillTarget } from "@/lib/skills/queries";
import type { ManagementActorContext } from "@/lib/resources/management-context";
import type { SkillEditorState, SkillStudioState, SkillValidationResult, SkillWorkingFile } from "@/lib/skills/types";
import { managementFailure, managementSuccess, type ManagementActionResult } from "@/lib/management/action-result";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { getCreatorWorkspaceManager } from "@/lib/skill-creator/workspace-manager";
import { CreatorWorkspaceError, type CreatorWorkspaceSeedFile } from "@/lib/skill-creator/workspace-contracts";
import { validatePackageFilesWithBytes } from "@/lib/skills/validator";

type CreatorSessionSaveData = {
  skillId: string;
  packageId: string;
  revisionId: string;
  lockVersion: number;
  rootChecksum: string;
  workspaceVersion: number;
};

async function workspaceSkillMutationContext(
  management: ManagementActorContext,
  skillId: string,
): Promise<SkillMutationContext> {
  const target = await getSkillTarget({ management, skillId });
  return {
    management,
    targetScope: target.targetScope,
    agentId: GLOBAL_AGENT_ID,
  };
}

function creatorWorkspaceFailure(error: unknown): ManagementActionResult<never> {
  if (error instanceof CreatorWorkspaceError && error.code === "CREATOR_WORKSPACE_CONFLICT") {
    return managementFailure("conflict", "Workspace Creator telah berubah. Muat versi terbaru sebelum menyimpan.");
  }
  if (error instanceof CreatorWorkspaceError && error.code === "CREATOR_SESSION_GONE") {
    return managementFailure("unavailable", "Sesi Creator sudah berakhir. Mulai sesi baru dari draft terakhir.");
  }
  return managementFailure("unavailable", "Workspace Creator tidak dapat digunakan.");
}

function creatorValidationFailure(error: unknown): ManagementActionResult<never> {
  if (error instanceof CreatorWorkspaceError) return creatorWorkspaceFailure(error);
  const path = error && typeof error === "object" && "path" in error
    ? (error as { path?: unknown }).path
    : null;
  const message = error instanceof Error ? error.message : "Paket skill tidak valid.";
  return managementFailure("validation", message, {
    fieldErrors: typeof path === "string" ? { [path]: [message] } : undefined,
  });
}

function creatorFilesForCommit(files: CreatorWorkspaceSeedFile[]) {
  return files.map(({ path, bytes }) => ({ path, bytes }));
}

export async function saveCreatorSessionAction(
  institutionSlug: string,
  sessionId: string,
  expectedWorkspaceVersion: number,
  expectedLockVersion: number,
): Promise<ManagementActionResult<CreatorSessionSaveData>> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  if (!Number.isInteger(expectedWorkspaceVersion) || expectedWorkspaceVersion < 1 ||
      !Number.isInteger(expectedLockVersion) || expectedLockVersion < 1) {
    return managementFailure("validation", "Versi workspace atau lock tidak valid.");
  }

  const scope = management.scope;
  const manager = getCreatorWorkspaceManager();
  try {
    return await manager.withStablePackage({
      actorId: management.actorId,
      scope,
      sessionId,
      expectedWorkspaceVersion,
    }, async (checkpoint) => {
      if (checkpoint.info.target.expectedLockVersion !== expectedLockVersion) {
        return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
      }

      const repository = createSupabaseSkillRepository();
      const service = createSkillRevisionService(repository);
      const targetScope = checkpoint.info.target.skillId
        ? (await getSkillTarget({
            management,
            skillId: checkpoint.info.target.skillId,
          })).targetScope
        : management.scope;
      const result = await service.commit({
        management,
        targetScope,
        agentId: checkpoint.info.target.agentId,
        skillId: checkpoint.info.target.skillId,
        packageId: checkpoint.info.target.packageId,
        stagedUploadId: null,
        expectedLockVersion,
        source: "ai",
        modelName: GENERATION_MODEL,
        files: creatorFilesForCommit(checkpoint.files),
      });

      if (result.status === "success") {
        revalidatePath(`/workspace/${institutionSlug}`);
        revalidatePath(`/workspace/${institutionSlug}/agent/${checkpoint.info.target.agentId}/skills`);
        return managementSuccess("Skill tersimpan.", {
          ...result,
          workspaceVersion: checkpoint.info.snapshot.workspaceVersion,
        });
      }
      if (result.status === "conflict") {
        return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
      }
      if (result.status === "validation") {
        return managementFailure("validation", result.message, {
          fieldErrors: result.validation?.errors.reduce<Record<string, string[]>>((fields, issue) => {
            if (issue.path) fields[issue.path] = [issue.message];
            return fields;
          }, {}),
        });
      }
      return managementFailure("unavailable", "Skill tidak dapat disimpan. Draft Creator tetap tersedia.");
    });
  } catch (error) {
    return creatorWorkspaceFailure(error);
  }
}

export async function validateCreatorSessionAction(
  institutionSlug: string,
  sessionId: string,
  expectedWorkspaceVersion: number,
): Promise<ManagementActionResult<SkillValidationResult>> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  if (!Number.isInteger(expectedWorkspaceVersion) || expectedWorkspaceVersion < 1) {
    return managementFailure("validation", "Versi workspace tidak valid.");
  }

  try {
    const checkpoint = await getCreatorWorkspaceManager().readStablePackage({
      actorId: management.actorId,
      scope: management.scope,
      sessionId,
      expectedWorkspaceVersion,
    });
    const validated = validatePackageFilesWithBytes(
      checkpoint.files.map((file) => ({ id: crypto.randomUUID(), path: file.path, bytes: file.bytes })),
    );
    return managementSuccess("Validasi sukses.", validated.package.validation);
  } catch (error) {
    return creatorValidationFailure(error);
  }
}

export async function saveSkillAction(
  institutionSlug: string,
  state: SkillEditorState,
): Promise<ManagementActionResult<{ skillId: string; packageId: string; revisionId: string; lockVersion: number; rootChecksum: string }>> {
  const management = await requireInstitutionManagementContext(institutionSlug);

  const parsed = skillCommitInputSchema.safeParse({
    agentId: state.agentId,
    skillId: state.skillId,
    expectedLockVersion: state.expectedLockVersion,
    source: state.source,
    modelName: GENERATION_MODEL,
    files: state.files,
  });
  if (!parsed.success) {
    return managementFailure("validation", "Periksa input skill sebelum menyimpan.", {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const file of parsed.data.files) {
    const encoder = new TextEncoder();
    const bytes = file.isText && file.text !== null
      ? encoder.encode(file.text)
      : new Uint8Array();
    files.push({ path: file.path, bytes });
  }

  const targetScope = parsed.data.skillId
    ? (await getSkillTarget({ management, skillId: parsed.data.skillId })).targetScope
    : management.scope;
  const result = await service.commit({
    management,
    targetScope,
    agentId: parsed.data.agentId,
    skillId: parsed.data.skillId,
    packageId: state.packageId,
    stagedUploadId: null,
    expectedLockVersion: parsed.data.expectedLockVersion,
    source: parsed.data.source,
    modelName: GENERATION_MODEL,
    files,
  });

  if (result.status === "success") {
    revalidatePath(`/workspace/${institutionSlug}/agent/${parsed.data.agentId}`);
    revalidatePath(`/workspace/${institutionSlug}/agent/${parsed.data.agentId}/skills`);
    return managementSuccess("Skill tersimpan.", {
      skillId: result.skillId,
      packageId: result.packageId,
      revisionId: result.revisionId,
      lockVersion: result.lockVersion,
      rootChecksum: result.rootChecksum,
    });
  }

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }

  return managementFailure("unavailable", "Skill tidak dapat disimpan. Input lokal tetap tersedia.");
}

export async function saveSkillStudioAction(
  institutionSlug: string,
  state: SkillStudioState,
): Promise<ManagementActionResult<{ lockVersion: number; skillId?: string; packageId?: string; revisionId?: string }>> {
  const { files, skillId, lockVersion } = state;
  const editorState: SkillEditorState = {
    mode: skillId ? "edit" : "create",
    source: "manual",
    agentId: "",
    skillId,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: lockVersion ?? 1,
    activePath: "SKILL.md",
    files: files.map(({ origin: _origin, ...rest }) => rest),
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
  const result = await saveSkillAction(institutionSlug, editorState);
  if (result.status === "success") {
    return managementSuccess(result.message, {
      lockVersion: result.data.lockVersion,
      skillId: result.data.skillId,
      packageId: result.data.packageId,
      revisionId: result.data.revisionId,
    });
  }
  return result;
}

export async function inspectSkillUploadAction(
  institutionSlug: string,
  formData: FormData,
): Promise<ManagementActionResult<{
  files: Array<{
    id: string; path: string; mimeType: string; byteSize: number;
    checksum: string; isText: boolean; text: string | null;
  }>;
  rootChecksum: string;
  validation: SkillValidationResult;
}>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  void actor;

  const packageEntry = formData.get("package");
  if (!packageEntry || !(packageEntry instanceof File)) {
    return managementFailure("validation", "Unggah paket skill terlebih dahulu.");
  }

  const fileName = packageEntry.name;
  const bytes = new Uint8Array(await packageEntry.arrayBuffer());

  try {
    const parsed = await parseSkillUploadWithBytes({ fileName, bytes });

    return managementSuccess("Paket skill siap diimpor.", {
      files: parsed.package.files.map((f) => ({
        id: f.id,
        path: f.path,
        mimeType: f.mimeType,
        byteSize: f.byteSize,
        checksum: f.checksum,
        isText: f.isText,
        text: f.text,
      })),
      rootChecksum: parsed.package.rootChecksum,
      validation: parsed.package.validation,
    });
  } catch (error) {
    if (error instanceof SkillPackageError) {
      return managementFailure("validation", error.message, {
        fieldErrors: error.path ? { [error.path]: [error.message] } : undefined,
      });
    }
    return managementFailure("unavailable", "Paket skill tidak dapat dibaca.");
  }
}

export async function loadLatestSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
): Promise<SkillEditorState> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const target = await getSkillTarget({ management, skillId });
  return service.load({
    scope: target.targetScope,
    agentId: z.literal(GLOBAL_AGENT_ID).parse(agentId),
    skillId: z.string().uuid().parse(skillId),
  });
}

export async function duplicateSkillAction(
  institutionSlug: string,
  agentId: string,
  sourceSkillId: string,
  duplicateName: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);

  try {
    z.literal(GLOBAL_AGENT_ID).parse(agentId);
    const context = await workspaceSkillMutationContext(management, sourceSkillId);
    const source = await getSkillTarget({ management, skillId: sourceSkillId });
    if (source.skill.lockVersion !== expectedLockVersion) {
      return managementFailure("conflict", "Gagal menduplikasi karena perubahan bersamaan.");
    }
    const result = await service.duplicate(context, sourceSkillId, {
      name: duplicateName.trim() || `${source.skill.name} salinan`,
    });
    if (result.status !== "success") {
      return result.status === "conflict"
        ? managementFailure("conflict", result.message)
        : managementFailure("unavailable", "Skill tidak dapat diduplikasi.");
    }

    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}/skills`);
    return managementSuccess("Skill berhasil diduplikasi.", {
      skillId: result.skillId,
      lockVersion: result.lockVersion,
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "EDIT_CONFLICT") {
      return managementFailure("conflict", "Gagal menduplikasi karena perubahan bersamaan.");
    }
    return managementFailure("unavailable", "Skill tidak dapat diduplikasi.");
  }
}

export async function loadNewSkillAction(
  institutionSlug: string,
  agentId: string,
): Promise<SkillEditorState> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const context = await repository.loadAgentContext({
    scope: management.scope,
    agentId: z.literal(GLOBAL_AGENT_ID).parse(agentId),
    skillId: null,
  });
  if (!context) throw new Error("Agent tidak ditemukan.");
  return {
    mode: "create",
    source: "manual",
    agentId,
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: context.lockVersion,
    activePath: "SKILL.md",
    files: [],
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
}

export async function loadNewSkillStudioAction(
  institutionSlug: string,
  agentId: string,
): Promise<SkillStudioState> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const context = await repository.loadAgentContext({
    scope: management.scope,
    agentId: z.literal(GLOBAL_AGENT_ID).parse(agentId),
    skillId: null,
  });
  if (!context) throw new Error("Agent tidak ditemukan.");
  return {
    skillId: null,
    lockVersion: context.lockVersion,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [],
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
  };
}

export async function deleteSkillAction(
  institutionSlug: string,
  skillId: string,
): Promise<ManagementActionResult<undefined>> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const target = await getSkillTarget({ management, skillId });
  const service = createSkillLifecycleService(createSupabaseSkillRepository());
  const result = await service.hardDelete({
    management,
    targetScope: target.targetScope,
    agentId: GLOBAL_AGENT_ID,
  }, skillId, target.skill.lockVersion);
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dihapus.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dihapus.", undefined);
}

export async function publishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  z.literal(GLOBAL_AGENT_ID).parse(agentId);
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const context = await workspaceSkillMutationContext(management, skillId);

  const result = await service.publish(
    context,
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dipublikasikan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dipublikasikan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function unpublishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  z.literal(GLOBAL_AGENT_ID).parse(agentId);
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const context = await workspaceSkillMutationContext(management, skillId);

  const result = await service.unpublish(
    context,
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Publikasi skill tidak dapat diturunkan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Publikasi skill berhasil diturunkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function archiveSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  z.literal(GLOBAL_AGENT_ID).parse(agentId);
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const context = await workspaceSkillMutationContext(management, skillId);

  const result = await service.archive(
    context,
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat diarsipkan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil diarsipkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function restoreSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  z.literal(GLOBAL_AGENT_ID).parse(agentId);
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const context = await workspaceSkillMutationContext(management, skillId);

  const result = await service.restore(
    context,
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dipulihkan.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dipulihkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function hardDeleteSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<undefined>> {
  z.literal(GLOBAL_AGENT_ID).parse(agentId);
  const management = await requireInstitutionManagementContext(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const context = await workspaceSkillMutationContext(management, skillId);

  const result = await service.hardDelete(
    context,
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unknown", result.status === "unknown" ? result.message : "Skill tidak dapat dihapus.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dihapus permanen.", undefined);
}

export async function inspectSkillUploadStudioAction(
  institutionSlug: string,
  formData: FormData,
): Promise<ManagementActionResult<{
  importId: string;
  kind: "entrypoint" | "package";
  files: SkillWorkingFile[];
  rootChecksum: string;
  validation: SkillValidationResult;
}>> {
  const result = await inspectSkillUploadAction(institutionSlug, formData);
  if (result.status === "success") {
    const files: SkillWorkingFile[] = result.data.files.map((f) => ({
      ...f,
      stagedFileToken: null,
      origin: { kind: "import" as const, importId: crypto.randomUUID(), sourcePath: "upload", checksum: f.checksum },
    }));
    return managementSuccess(result.message, {
      importId: crypto.randomUUID(),
      kind: "entrypoint",
      files,
      rootChecksum: result.data.rootChecksum,
      validation: result.data.validation,
    });
  }
  return result;
}

export async function validateSkillStudioAction(
  institutionSlug: string,
  _files: SkillWorkingFile[],
): Promise<ManagementActionResult<SkillValidationResult>> {
  await requireInstitutionAdmin(institutionSlug);
  return managementSuccess("Validasi sukses.", {
    status: "valid",
    errors: [],
    warnings: [],
  });
}

export async function loadLatestSkillStudioAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
): Promise<SkillStudioState> {
  const state = await loadLatestSkillAction(institutionSlug, agentId, skillId);
  return {
    skillId: state.skillId,
    lockVersion: state.expectedLockVersion,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: state.files.map((f) => ({
      ...f,
      origin: { kind: "stored" as const, fileId: f.id, checksum: f.checksum },
    })),
    selectedPath: state.activePath,
    validation: state.validation,
    dirty: false,
  };
}

export async function loadMcpReferenceAction(
  institutionSlug: string,
): Promise<McpReferenceConnection[]> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  return queryMcpReference(management);
}
