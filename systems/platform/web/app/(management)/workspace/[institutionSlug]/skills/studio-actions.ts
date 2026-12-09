"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin, requireInstitutionManagementContext } from "@/lib/auth/access";
import { parseSkillUploadWithBytes } from "@/lib/skills/archive";
import { SkillPackageError } from "@/lib/skills/errors";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { ManagementActorContext } from "@/lib/resources/management-context";
import type {
  SkillEditorState,
  SkillStudioState,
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
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import {
  duplicateSkillInApi,
  getSkillTargetFromApi,
  hardDeleteSkillInApi,
  saveSkillToApi,
  validateSkillFromApi,
} from "@/lib/skills/api-client";
import { apiServerRequest } from "@/lib/api/server-request";

function revalidateWorkspace(institutionSlug: string) {
  revalidatePath(`/workspace/${institutionSlug}`);
  revalidatePath(`/workspace/${institutionSlug}/skills`);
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
  institutionSlug: string,
  state: SkillEditorState,
): Promise<
  ManagementActionResult<{
    skillId: string;
    packageId: string;
    revisionId: string;
    lockVersion: number;
    rootChecksum: string;
  }>
> {
  const management = await requireInstitutionManagementContext(institutionSlug);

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

  const result = await saveSkillToApi(management, {
    skillId: state.skillId,
    expectedLockVersion: state.expectedLockVersion,
    source: state.source,
    ownerInstitutionId: management.scope.institutionId,
    files: state.files as SkillWorkingFile[],
  });

  if (result.status === "success") {
    revalidateWorkspace(institutionSlug);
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
    return managementFailure("validation", result.message);
  }
  return managementFailure(
    "unavailable",
    "Skill tidak dapat disimpan. Input lokal tetap tersedia.",
  );
}

export async function saveSkillStudioAction(
  institutionSlug: string,
  state: SkillStudioState,
): Promise<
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
    expectedLockVersion: lockVersion ?? 0,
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
): Promise<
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
  await requireInstitutionAdmin(institutionSlug);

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
  skillId: string,
): Promise<SkillEditorState> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const target = await getSkillTargetFromApi(management, z.uuid().parse(skillId));
  return editorFromDetail(target);
}

export async function duplicateSkillAction(
  institutionSlug: string,
  sourceSkillId: string,
  duplicateName: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await duplicateSkillInApi(management, sourceSkillId, {
    name: duplicateName.trim() || undefined,
    expectedLockVersion,
  });
  if (result.status !== "success") {
    return result.status === "conflict"
      ? managementFailure("conflict", result.message)
      : managementFailure("unavailable", "Skill tidak dapat diduplikasi.");
  }
  revalidateWorkspace(institutionSlug);
  return managementSuccess("Skill berhasil diduplikasi.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function loadNewSkillAction(institutionSlug: string): Promise<SkillEditorState> {
  await requireInstitutionManagementContext(institutionSlug);
  const initial = createInitialSkillStudioState({ agentId: GLOBAL_AGENT_ID, lockVersion: 0 });
  return {
    mode: "create",
    source: "manual",
    agentId: GLOBAL_AGENT_ID,
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: 0,
    activePath: "SKILL.md",
    files: initial.files,
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
}

export async function loadNewSkillStudioAction(institutionSlug: string): Promise<SkillStudioState> {
  await requireInstitutionManagementContext(institutionSlug);
  const initial = createInitialSkillStudioState({ agentId: GLOBAL_AGENT_ID, lockVersion: 0 });
  return {
    skillId: null,
    lockVersion: 0,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: initial.files,
    selectedPath: "SKILL.md",
    validation: null,
    dirty: false,
  };
}

async function changePublication(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
  status: "published" | "unpublished",
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  await requireInstitutionManagementContext(institutionSlug);
  const result = await apiServerRequest<{ lock_version?: number }>(
    `/api/workspaces/${institutionSlug}/skills/${skillId}/publication`,
    { method: "POST", body: { expectedLockVersion: lockVersion, status } },
  );
  if (!result.ok) {
    if (result.status === 409)
      return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
    return managementFailure("unavailable", "Skill tidak dapat dipublikasikan.");
  }
  revalidateWorkspace(institutionSlug);
  return managementSuccess(
    status === "published"
      ? "Skill berhasil dipublikasikan."
      : "Publikasi skill berhasil diturunkan.",
    { skillId, lockVersion: result.data?.lock_version ?? lockVersion },
  );
}

export async function publishSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changePublication(institutionSlug, skillId, lockVersion, "published");
}

export async function unpublishSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changePublication(institutionSlug, skillId, lockVersion, "unpublished");
}

async function changeLifecycle(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
  action: "archive" | "restore",
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  await requireInstitutionManagementContext(institutionSlug);
  const result = await apiServerRequest<{ lock_version?: number }>(
    `/api/workspaces/${institutionSlug}/skills/${skillId}/${action}`,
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
  revalidateWorkspace(institutionSlug);
  return managementSuccess(
    action === "archive" ? "Skill berhasil diarsipkan." : "Skill berhasil dipulihkan.",
    { skillId, lockVersion: result.data?.lock_version ?? lockVersion },
  );
}

export async function archiveSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changeLifecycle(institutionSlug, skillId, lockVersion, "archive");
}

export async function restoreSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  return changeLifecycle(institutionSlug, skillId, lockVersion, "restore");
}

export async function hardDeleteSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await hardDeleteSkillInApi(management, skillId, lockVersion);
  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unknown", "Skill tidak dapat dihapus.");
  }
  revalidateWorkspace(institutionSlug);
  return managementSuccess("Skill berhasil dihapus permanen.", undefined);
}

export async function inspectSkillUploadStudioAction(
  institutionSlug: string,
  formData: FormData,
): Promise<
  ManagementActionResult<{
    importId: string;
    kind: "entrypoint" | "package";
    files: SkillWorkingFile[];
    rootChecksum: string;
    validation: SkillValidationResult;
  }>
> {
  const result = await inspectSkillUploadAction(institutionSlug, formData);
  if (result.status === "success") {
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
  files: SkillWorkingFile[],
): Promise<ManagementActionResult<SkillValidationResult>> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const validation = await validateSkillFromApi(management, files);
  return managementSuccess("Validasi selesai.", validation);
}

export async function loadLatestSkillStudioAction(
  institutionSlug: string,
  skillId: string,
): Promise<SkillStudioState> {
  const state = await loadLatestSkillAction(institutionSlug, skillId);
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
  const management: ManagementActorContext =
    await requireInstitutionManagementContext(institutionSlug);
  return queryMcpReference(management);
}
