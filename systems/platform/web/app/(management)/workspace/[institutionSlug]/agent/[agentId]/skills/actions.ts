"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { skillCommitInputSchema } from "@/lib/skills/schema";
import { parseSkillUploadWithBytes } from "@/lib/skills/archive";
import { SkillPackageError } from "@/lib/skills/errors";
import type { SkillEditorState, SkillValidationResult, SkillPackageFile } from "@/lib/skills/types";
import { managementFailure, managementSuccess, type ManagementActionResult } from "@/lib/management/action-result";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createSkillGenerator, type SkillGeneratorRequest } from "@/lib/skills/generator";
import { aiGateway } from "@/lib/ai/gateway";

export async function saveSkillAction(
  institutionSlug: string,
  state: SkillEditorState,
): Promise<ManagementActionResult<{ skillId: string; packageId: string; revisionId: string; lockVersion: number; rootChecksum: string }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  const parsed = skillCommitInputSchema.safeParse({
    agentId: state.agentId,
    skillId: state.skillId,
    expectedLockVersion: state.expectedLockVersion,
    source: state.source,
    modelName: GENERATION_MODEL,
    files: state.files,
    stagedUploadId: state.stagedUploadId,
  });
  if (!parsed.success) {
    return managementFailure("validation", "Periksa input skill sebelum menyimpan.", {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  if (parsed.data.stagedUploadId) {
    const files: Array<{ id: string; path: string; bytes: Uint8Array; stagedFileToken: string | null }> = [];
    for (const file of parsed.data.files) {
      const encoder = new TextEncoder();
      const bytes = file.isText && file.text !== null
        ? encoder.encode(file.text)
        : new Uint8Array();
      files.push({ id: file.id, path: file.path, bytes, stagedFileToken: file.stagedFileToken });
    }

    const result = await service.commitPrepared({
      actorId: actor.id,
      institutionId: membership.institutionId,
      agentId: parsed.data.agentId,
      skillId: parsed.data.skillId,
      packageId: state.packageId,
      stagedUploadId: parsed.data.stagedUploadId,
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

    if (result.status === "validation") {
      return managementFailure("validation", result.message, {
        fieldErrors: result.validation?.errors.reduce<Record<string, string[]>>((acc, e) => {
          const key = e.path ?? "__root__";
          (acc[key] ??= []).push(e.message);
          return acc;
        }, {}),
      });
    }

    return managementFailure("unavailable", "Skill tidak dapat disimpan. Input lokal tetap tersedia.");
  }

  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const file of parsed.data.files) {
    const encoder = new TextEncoder();
    const bytes = file.isText && file.text !== null
      ? encoder.encode(file.text)
      : new Uint8Array();
    files.push({ path: file.path, bytes });
  }

  const result = await service.commit({
    actorId: actor.id,
    institutionId: membership.institutionId,
    agentId: parsed.data.agentId,
    skillId: parsed.data.skillId,
    packageId: state.packageId,
    stagedUploadId: state.stagedUploadId,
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
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  return service.load({
    institutionId: membership.institutionId,
    agentId: z.string().uuid().parse(agentId),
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
  institutionSlug: string,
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
  await requireInstitutionAdmin(institutionSlug);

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
  institutionSlug: string,
  agentId: string,
  sourceSkillId: string,
  duplicateName: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    const result = await service.duplicate({
      actorId: actor.id,
      institutionId: membership.institutionId,
      agentId,
      sourceSkillId,
      expectedLockVersion,
      duplicateName,
    });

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

export async function deleteSkillAction(
  institutionSlug: string,
  skillId: string,
): Promise<ManagementActionResult<undefined>> {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const supabase = createAdminSupabase();

  const { error } = await supabase
    .from("skills")
    .delete()
    .eq("id", skillId)
    .eq("institution_id", membership.institutionId);

  if (error) {
    return managementFailure("unavailable", "Skill tidak dapat dihapus.");
  }

  revalidatePath(`/workspace/${institutionSlug}`);
  return managementSuccess("Skill berhasil dihapus.", undefined);
}
