"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requirePlatformAdmin, requirePlatformManagementContext } from "@/lib/auth/access";
import { parseSkillUploadWithBytes } from "@/lib/skills/archive";
import { SkillPackageError } from "@/lib/skills/errors";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { resourceRevalidationPaths } from "@/lib/resources/cache";
import type { ResourceScope } from "@/lib/resources/scope";
import { getSkillCollection, getSkillTarget } from "@/lib/skills/queries";
import type { ManagementActorContext } from "@/lib/resources/management-context";
import type {
  SkillEditorState,
  SkillStudioState,
  SkillSummary,
  SkillValidationResult,
  SkillWorkingFile,
} from "@/lib/skills/types";
import {
  managementFailure,
  managementSuccess,
  type ManagementActionResult,
} from "@/lib/management/action-result";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import {
  duplicateSkillInApi,
  getSkillTargetFromApi,
  hardDeleteSkillInApi,
  saveSkillToApi,
  validateSkillFromApi,
} from "@/lib/skills/api-client";
import { apiServerRequest } from "@/lib/api/server-request";
import { withComputedIntegrity } from "@/lib/skills/integrity";

function revalidateSkillPortals(scope: ResourceScope, skillId?: string) {
  for (const path of resourceRevalidationPaths({ domain: "skills", scope, resourceId: skillId })) {
    revalidatePath(path);
  }
}

async function platformSkillMutationContext(
  management: ManagementActorContext,
  skillId: string,
): Promise<ResourceScope> {
  const target = await getSkillTarget({ management, skillId });
  return target.targetScope;
}

function editorFromDetail(
  detail: Awaited<ReturnType<typeof getSkillTargetFromApi>>,
): SkillEditorState {
  const editor = detail.detail.editor;
  return {
    mode: editor.skillId ? "edit" : "create",
    source: editor.source as SkillEditorState["source"],
    agentId: GLOBAL_AGENT_ID,
    skillId: editor.skillId,
    packageId: editor.packageId,
    packageRevisionId: editor.packageRevisionId,
    stagedUploadId: null,
    expectedLockVersion: editor.expectedLockVersion,
    activePath: editor.activePath,
    files: editor.files,
    validation: editor.validation,
    dirty: false,
  };
}

export async function saveSkillAction(
  state: SkillEditorState,
  ownerRequest?: SkillStudioState["ownerRequest"],
): Promise<
  ManagementActionResult<{
    skillId: string;
    packageId: string;
    revisionId: string;
    lockVersion: number;
    rootChecksum: string;
  }>
> {
  const management = await requirePlatformManagementContext();

  const parsed = z
    .object({
      skillId: z.uuid().nullable(),
      expectedLockVersion: z.number().int().nonnegative(),
      source: z.enum(["manual", "ai", "import", "duplicate", "evaluation", "migration"]),
      files: z
        .array(
          z.object({
            id: z.uuid(),
            path: z.string(),
            mimeType: z.string(),
            byteSize: z.number(),
            checksum: z.string(),
            isText: z.boolean(),
            text: z.string().nullable(),
            stagedFileToken: z.uuid().nullable(),
          }),
        )
        .min(1),
    })
    .safeParse(state);
  if (!parsed.success) {
    return managementFailure("validation", "Periksa input skill sebelum menyimpan.", {
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    });
  }

  const ownerInstitutionId =
    !state.skillId && ownerRequest?.kind === "institution" ? ownerRequest.institutionId : null;

  const result = await saveSkillToApi(management, {
    skillId: state.skillId,
    expectedLockVersion: state.expectedLockVersion,
    source: state.source,
    ownerInstitutionId,
    files: withComputedIntegrity(state.files) as SkillWorkingFile[],
  });

  if (result.status === "success") {
    const scope: ResourceScope = state.skillId
      ? await platformSkillMutationContext(management, result.skillId)
      : ownerInstitutionId
        ? { kind: "institution", institutionId: ownerInstitutionId, institutionSlug: "" }
        : { kind: "platform" };
    if (scope.kind === "institution" && !scope.institutionSlug) {
      revalidatePath("/platform/skills");
    } else {
      revalidateSkillPortals(scope, result.skillId);
    }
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
  if (result.status === "validation") {
    return managementFailure("validation", result.message, {
      fieldErrors: result.validation?.errors as never,
    });
  }
  return managementFailure(
    "unavailable",
    "Skill tidak dapat disimpan. Input lokal tetap tersedia.",
  );
}

export async function saveSkillStudioAction(state: SkillStudioState): Promise<
  ManagementActionResult<{
    lockVersion: number;
    skillId?: string;
    packageId?: string;
    revisionId?: string;
  }>
> {
  const { files, skillId, lockVersion } = state;
  const editorState: SkillEditorState = {
    mode: skillId ? "edit" : "create",
    source: "manual",
    agentId: GLOBAL_AGENT_ID,
    skillId,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: skillId ? (lockVersion ?? 1) : 0,
    activePath: "SKILL.md",
    files: files.map(({ origin: _origin, ...rest }) => rest),
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
  const result = await saveSkillAction(editorState, state.ownerRequest);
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

export async function inspectSkillUploadAction(formData: FormData): Promise<
  ManagementActionResult<{
    files: Array<{
      id: string;
      path: string;
      mimeType: string;
      byteSize: number;
      checksum: string;
      isText: boolean;
      text: string | null;
    }>;
    rootChecksum: string;
    validation: SkillValidationResult;
  }>
> {
  await requirePlatformAdmin();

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

export async function loadLatestSkillAction(skillId: string): Promise<SkillEditorState> {
  const management = await requirePlatformManagementContext();
  const target = await getSkillTargetFromApi(management, z.uuid().parse(skillId));
  return editorFromDetail(target);
}

export async function duplicateSkillAction(
  sourceSkillId: string,
  duplicateName: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const management = await requirePlatformManagementContext();
  const result = await duplicateSkillInApi(management, sourceSkillId, {
    name: duplicateName.trim() || undefined,
    expectedLockVersion,
  });
  if (result.status !== "success") {
    return result.status === "conflict"
      ? managementFailure("conflict", result.message)
      : managementFailure("unavailable", "Skill tidak dapat diduplikasi.");
  }
  revalidatePath("/platform/skills");
  return managementSuccess("Skill berhasil diduplikasi.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function duplicateSkillCollectionAction(
  sourceSkillId: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return duplicateSkillAction(sourceSkillId, "", expectedLockVersion);
}

export async function loadNewSkillAction(): Promise<SkillEditorState> {
  await requirePlatformAdmin();
  const initial = createInitialSkillStudioState({ agentId: GLOBAL_AGENT_ID, lockVersion: 1 });
  return {
    mode: "create",
    source: "manual",
    agentId: GLOBAL_AGENT_ID,
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: 1,
    activePath: "SKILL.md",
    files: initial.files,
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
}

export async function loadNewSkillStudioAction(): Promise<SkillStudioState> {
  await requirePlatformAdmin();
  return createInitialSkillStudioState({
    agentId: GLOBAL_AGENT_ID,
    lockVersion: 1,
  });
}

export async function deleteSkillAction(skillId: string): Promise<ManagementActionResult> {
  const management = await requirePlatformManagementContext();
  const target = await getSkillTarget({ management, skillId });
  const result = await hardDeleteSkillInApi(management, skillId, target.skill.lockVersion);
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dihapus.");
  }
  revalidateSkillPortals(target.targetScope, skillId);
  return managementSuccess("Skill berhasil dihapus.", undefined);
}

async function changePublication(
  skillId: string,
  lockVersion: number,
  status: "published" | "unpublished",
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const management = await requirePlatformManagementContext();
  const target = await getSkillTarget({ management, skillId });
  const endpoint = `/api/platform/skills/${skillId}/publication`;
  const result = await apiServerRequest<{ lock_version?: number }>(endpoint, {
    method: "POST",
    body: { expectedLockVersion: lockVersion, status },
  });
  if (!result.ok) {
    if (result.status === 409)
      return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
    return managementFailure("unavailable", "Skill tidak dapat dipublikasikan.");
  }
  revalidateSkillPortals(target.targetScope, skillId);
  return managementSuccess(
    status === "published"
      ? "Skill berhasil dipublikasikan."
      : "Publikasi skill berhasil diturunkan.",
    { skillId, lockVersion: result.data?.lock_version ?? lockVersion },
  );
}

export async function publishSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changePublication(skillId, lockVersion, "published");
}

export async function unpublishSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changePublication(skillId, lockVersion, "unpublished");
}

async function changeLifecycle(
  skillId: string,
  lockVersion: number,
  action: "archive" | "restore",
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const management = await requirePlatformManagementContext();
  const target = await getSkillTarget({ management, skillId });
  const result = await apiServerRequest<{ lock_version?: number }>(
    `/api/platform/skills/${skillId}/${action}`,
    { method: "POST", body: { expectedLockVersion: lockVersion } },
  );
  if (!result.ok) {
    if (result.status === 409)
      return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
    return managementFailure(
      "unavailable",
      action === "archive" ? "Skill tidak dapat diarsipkan." : "Skill tidak dapat dipulihkan.",
    );
  }
  revalidateSkillPortals(target.targetScope, skillId);
  return managementSuccess(
    action === "archive" ? "Skill berhasil diarsipkan." : "Skill berhasil dipulihkan.",
    { skillId, lockVersion: result.data?.lock_version ?? lockVersion },
  );
}

export async function archiveSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changeLifecycle(skillId, lockVersion, "archive");
}

export async function restoreSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changeLifecycle(skillId, lockVersion, "restore");
}

export async function hardDeleteSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult> {
  const management = await requirePlatformManagementContext();
  const target = await getSkillTarget({ management, skillId });
  const result = await hardDeleteSkillInApi(management, skillId, lockVersion);
  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unknown", "Skill tidak dapat dihapus.");
  }
  revalidateSkillPortals(target.targetScope, skillId);
  return managementSuccess("Skill berhasil dihapus permanen.", undefined);
}

export async function inspectSkillUploadStudioAction(formData: FormData): Promise<
  ManagementActionResult<{
    importId: string;
    kind: "entrypoint" | "package";
    files: SkillWorkingFile[];
    rootChecksum: string;
    validation: SkillValidationResult;
  }>
> {
  const result = await inspectSkillUploadAction(formData);
  if (result.status === "success") {
    const entry = formData.get("package");
    const fileName = entry instanceof File ? entry.name : "";
    const files: SkillWorkingFile[] = result.data.files.map((f) => ({
      ...f,
      stagedFileToken: null,
      origin: {
        kind: "import" as const,
        importId: crypto.randomUUID(),
        sourcePath: "upload",
        checksum: f.checksum,
      },
    }));
    return managementSuccess(result.message, {
      importId: crypto.randomUUID(),
      kind: /\.zip$/i.test(fileName) ? "package" : "entrypoint",
      files,
      rootChecksum: result.data.rootChecksum,
      validation: result.data.validation,
    });
  }
  return result;
}

export async function validateSkillStudioAction(
  files: SkillWorkingFile[],
): Promise<ManagementActionResult<SkillValidationResult>> {
  const management = await requirePlatformManagementContext();
  const validation = await validateSkillFromApi(management, withComputedIntegrity(files));
  return managementSuccess("Validasi selesai.", validation);
}

export async function loadLatestSkillStudioAction(skillId: string): Promise<SkillStudioState> {
  const state = await loadLatestSkillAction(skillId);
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

export async function loadSkillCollectionAction(): Promise<{
  skills: SkillSummary[];
}> {
  const management = await requirePlatformManagementContext();
  const data = await getSkillCollection({
    management,
    ownerFilter: { kind: "all" },
    cursor: null,
  });
  return { skills: data.skills };
}

export async function loadMcpReferenceAction(): Promise<McpReferenceConnection[]> {
  const management = await requirePlatformManagementContext();
  return queryMcpReference(management);
}
