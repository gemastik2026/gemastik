"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { agentDraftSchema } from "@/lib/agents/schema";
import { saveAgentDraft, getAgentEditorData } from "@/lib/agents/service";
import type { AgentDraft } from "@/lib/agents/types";
import { managementFailure, managementSuccess, type ManagementActionResult } from "@/lib/management/action-result";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";

export async function saveAgentAction(
  institutionSlug: string,
  draft: AgentDraft,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = agentDraftSchema.safeParse({ ...draft, institutionId: membership.institutionId });
  if (!parsed.success) {
    return managementFailure("validation", "Periksa input draft sebelum menyimpan.", {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }
  try {
    const result = await saveAgentDraft({
      actorId: actor.id,
      institutionId: membership.institutionId,
      draft: parsed.data,
      expectedLockVersion,
    });
    revalidatePath(`/workspace/${institutionSlug}/agent/${parsed.data.id}`);
    revalidatePath(`/workspace/${institutionSlug}/agent`);
    return managementSuccess("Draft tersimpan.", result);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "EDIT_CONFLICT") {
      return managementFailure("conflict", "Draft telah berubah. Muat versi terbaru sebelum memilih perubahan yang dipakai.");
    }
    return managementFailure("unavailable", "Draft tidak dapat disimpan. Input lokal tetap tersedia.");
  }
}

export async function loadLatestAgentAction(institutionSlug: string, agentId: string) {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const data = await getAgentEditorData(membership.institutionId, z.string().uuid().parse(agentId));
  if (!data.draft) throw new Error("Agent tidak ditemukan di instansi ini.");
  return data.draft;
}

export async function duplicateSkillWithPackageAction(
  institutionSlug: string,
  agentId: string,
  sourceSkillId: string,
  duplicateName: string,
  expectedLockVersion: number,
): Promise<ManagementActionResult<AgentDraft>> {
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

    const fresh = await getAgentEditorData(membership.institutionId, agentId);
    if (!fresh.draft) throw new Error("Draft agent tidak ditemukan setelah duplikasi.");

    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
    return managementSuccess("Skill berhasil diduplikasi.", fresh.draft);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "EDIT_CONFLICT") {
      return managementFailure("conflict", "Gagal menduplikasi karena perubahan bersamaan.");
    }
    return managementFailure("unavailable", "Skill tidak dapat diduplikasi.");
  }
}

export async function createAgentAction(institutionSlug: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const { data, error } = await createAdminSupabase()
    .from("agents")
    .insert({
      institution_id: membership.institutionId,
      name: "Agent baru",
      description: "",
      instructions: "",
      fallback_message: "Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia.",
      created_by: actor.id,
      updated_by: actor.id,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error("Agent baru tidak dapat dibuat.");
  redirect(`/workspace/${institutionSlug}/agent/${data.id}`);
}
