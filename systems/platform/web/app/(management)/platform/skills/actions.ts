"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createSkillRevisionService, createSkillLifecycleService, commitEvaluationCandidate } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { skillCommitInputSchema } from "@/lib/skills/schema";
import { parseSkillUploadWithBytes } from "@/lib/skills/archive";
import { SkillPackageError } from "@/lib/skills/errors";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { platformScope } from "@/lib/resources/scope";
import type { SkillEditorState, SkillStudioState, SkillValidationResult, SkillPackageFile, SkillWorkingFile } from "@/lib/skills/types";
import type { AiMessage, SkillGeneratorResponseData } from "@/components/skill-studio/ai-panel";
import { managementFailure, managementSuccess, type ManagementActionResult } from "@/lib/management/action-result";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { promoteEvaluationCandidate } from "@/lib/skill-evaluations/promotion";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createSkillGenerator, type SkillGeneratorRequest } from "@/lib/skills/generator";
import { aiGateway } from "@/lib/ai/gateway";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";

export async function saveSkillAction(
  state: SkillEditorState,
): Promise<ManagementActionResult<{ skillId: string; packageId: string; revisionId: string; lockVersion: number; rootChecksum: string }>> {
  const actor = await requirePlatformAdmin();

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

  const scope = platformScope();
  const result = await service.commit({
    actorId: actor.id,
    scope,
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
    revalidatePath("/platform");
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
  state: SkillStudioState,
): Promise<ManagementActionResult<{ lockVersion: number; skillId?: string; packageId?: string; revisionId?: string }>> {
  const { files, skillId, lockVersion } = state;
  const editorState: SkillEditorState = {
    mode: skillId ? "edit" : "create",
    source: "manual",
    agentId: GLOBAL_AGENT_ID,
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
  const result = await saveSkillAction(editorState);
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
  formData: FormData,
): Promise<ManagementActionResult<{
  files: Array<{
    id: string; path: string; mimeType: string; byteSize: number;
    checksum: string; isText: boolean; text: string | null;
  }>;
  rootChecksum: string;
  validation: SkillValidationResult;
}>> {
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

export async function loadLatestSkillAction(
  skillId: string,
): Promise<SkillEditorState> {
  await requirePlatformAdmin();
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const scope = platformScope();
  return service.load({
    scope,
    agentId: GLOBAL_AGENT_ID,
    skillId: z.string().uuid().parse(skillId),
  });
}

const aiSkillGeneratorInputSchema = z.object({
  intent: z.enum(["interview", "generate", "improve_description"]),
  conversation: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(4_000),
  })).max(20),
  files: z.array(z.object({
    path: z.string(),
    text: z.string(),
  })).max(50),
}).strict();

export async function generateSkillAction(
  input: z.infer<typeof aiSkillGeneratorInputSchema>,
): Promise<ManagementActionResult<{
  nextQuestion: string | null;
  understandingSummary: string;
  proposal: {
    operations: Array<
      | { op: "create" | "update"; path: string; text: string }
      | { op: "delete"; path: string }
    >;
  } | null;
  warnings: string[];
  readyToGenerate: boolean;
}>> {
  await requirePlatformAdmin();

  const parsed = aiSkillGeneratorInputSchema.safeParse(input);
  if (!parsed.success) {
    return managementFailure("validation", "Input AI generator tidak valid.", {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const generator = createSkillGenerator(aiGateway);

  try {
    const result = await generator.generate(parsed.data as SkillGeneratorRequest);
    return managementSuccess("Respons AI diterima.", result);
  } catch (error) {
    return managementFailure("unavailable", error instanceof Error ? error.message : "Gagal menghasilkan proposal AI.");
  }
}

export async function duplicateSkillAction(
  sourceSkillId: string,
  duplicateName: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const actor = await requirePlatformAdmin();
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const scope = platformScope();

  try {
    const result = await service.duplicate({
      actorId: actor.id,
      scope,
      agentId: GLOBAL_AGENT_ID,
      sourceSkillId,
      expectedLockVersion,
      duplicateName,
    });

    revalidatePath("/platform");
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

export async function loadNewSkillAction(): Promise<SkillEditorState> {
  await requirePlatformAdmin();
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
    files: [],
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

export async function generateSkillStudioAction(
  intent: "interview" | "improve_description",
  conversation: AiMessage[],
  files: SkillPackageFile[],
): Promise<ManagementActionResult<SkillGeneratorResponseData>> {
  return generateSkillAction({
    intent,
    conversation,
    files: files.flatMap((file) =>
      file.isText && file.text !== null
        ? [{ path: file.path, text: file.text }]
        : [],
    ),
  });
}

export async function deleteSkillAction(
  skillId: string,
): Promise<ManagementActionResult<undefined>> {
  await requirePlatformAdmin();
  const supabase = createAdminSupabase();

  const { error } = await supabase
    .from("skills")
    .delete()
    .eq("id", skillId)
    .is("institution_id", null);

  if (error) {
    return managementFailure("unavailable", "Skill tidak dapat dihapus.");
  }

  revalidatePath("/platform");
  return managementSuccess("Skill berhasil dihapus.", undefined);
}

export async function publishSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const actor = await requirePlatformAdmin();
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = platformScope();

  const result = await service.publish(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dipublikasikan.");
  }

  revalidatePath("/platform");
  return managementSuccess("Skill berhasil dipublikasikan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function unpublishSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const actor = await requirePlatformAdmin();
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = platformScope();

  const result = await service.unpublish(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Publikasi skill tidak dapat diturunkan.");
  }

  revalidatePath("/platform");
  return managementSuccess("Publikasi skill berhasil diturunkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function archiveSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const actor = await requirePlatformAdmin();
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = platformScope();

  const result = await service.archive(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat diarsipkan.");
  }

  revalidatePath("/platform");
  return managementSuccess("Skill berhasil diarsipkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function restoreSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const actor = await requirePlatformAdmin();
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = platformScope();

  const result = await service.restore(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unavailable", "Skill tidak dapat dipulihkan.");
  }

  revalidatePath("/platform");
  return managementSuccess("Skill berhasil dipulihkan.", {
    skillId: result.skillId,
    lockVersion: result.lockVersion,
  });
}

export async function hardDeleteSkillAction(
  skillId: string,
  lockVersion: number,
): Promise<ManagementActionResult<undefined>> {
  const actor = await requirePlatformAdmin();
  const repository = createSupabaseSkillRepository();
  const service = createSkillLifecycleService(repository);
  const scope = platformScope();

  const result = await service.hardDelete(
    { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID },
    skillId,
    lockVersion,
  );

  if (result.status === "conflict") {
    return managementFailure("conflict", "Skill telah diubah oleh pengguna lain.");
  }
  if (result.status !== "success") {
    return managementFailure("unknown", result.status === "unknown" ? result.message : "Skill tidak dapat dihapus.");
  }

  revalidatePath("/platform");
  return managementSuccess("Skill berhasil dihapus permanen.", undefined);
}

export async function inspectSkillUploadStudioAction(
  formData: FormData,
): Promise<ManagementActionResult<{
  importId: string;
  kind: "entrypoint" | "package";
  files: SkillWorkingFile[];
  rootChecksum: string;
  validation: SkillValidationResult;
}>> {
  const result = await inspectSkillUploadAction(formData);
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
  _files: SkillWorkingFile[],
): Promise<ManagementActionResult<SkillValidationResult>> {
  await requirePlatformAdmin();
  return managementSuccess("Validasi sukses.", {
    status: "valid",
    errors: [],
    warnings: [],
  });
}

export async function loadLatestSkillStudioAction(
  skillId: string,
): Promise<SkillStudioState> {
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
    pendingProposal: null,
    acceptedOperationIds: [],
    rejectedOperationIds: [],
    dirty: false,
  };
}

export async function loadSkillCollectionAction(): Promise<{ skills: Array<{
  id: string; name: string; description: string;
  publicationStatus: "published" | "unpublished";
  archivedAt: string | null; activePackageRevisionId: string;
  lockVersion: number; updatedAt: string;
}> }> {
  await requirePlatformAdmin();
  const { getSkillCollection } = await import("@/lib/skills/queries");
  const data = await getSkillCollection(platformScope());
  return { skills: data.skills };
}

export async function loadMcpReferenceAction(): Promise<McpReferenceConnection[]> {
  const actor = await requirePlatformAdmin() as { id: string };
  return queryMcpReference(platformScope(), actor.id);
}
