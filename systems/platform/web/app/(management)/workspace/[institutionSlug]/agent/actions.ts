"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { saveLiveAgentConfig, getAgentEditorData, getAgentSkillCollection } from "@/lib/agents/service";
import { getWorkspaceAgent } from "@/lib/agents/workspace-agent";
import type { AgentDraft } from "@/lib/agents/types";
import { agentDraftSchema } from "@/lib/agents/schema";
import { managementFailure, managementSuccess, type ManagementActionResult } from "@/lib/management/action-result";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService, createSkillLifecycleService } from "@/lib/skills/service";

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
  const { id: agentId, name, description, instructions, fallbackMessage, scenarios } = parsed.data;
  try {
    const result = await saveLiveAgentConfig({
      actorId: actor.id,
      institutionId: membership.institutionId,
      agentId,
      expectedLockVersion,
      name,
      description,
      instructions,
      fallbackMessage,
      scenarios,
    });
    revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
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

export async function loadSkillCollectionAction(institutionSlug: string, agentId: string) {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const data = await getAgentSkillCollection(membership.institutionId, agentId);
  return data;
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

export async function resolveAgentRedirectAction(
  institutionSlug: string,
): Promise<string> {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const agent = await getWorkspaceAgent(membership.institutionId);
  return agent.id;
}

async function skillMutation<T>(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
  mutate: (ctx: { actorId: string; institutionId: string; agentId: string }) => Promise<T>,
): Promise<T | { status: string; message: string }> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const ctx = { actorId: actor.id, institutionId: membership.institutionId, agentId };
  return mutate(ctx);
}

export async function publishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.publish(
    { actorId: actor.id, institutionId: membership.institutionId, agentId },
    skillId,
    lockVersion,
  );
  revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
  return result;
}

export async function unpublishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.unpublish(
    { actorId: actor.id, institutionId: membership.institutionId, agentId },
    skillId,
    lockVersion,
  );
  revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
  return result;
}

export async function archiveSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.archive(
    { actorId: actor.id, institutionId: membership.institutionId, agentId },
    skillId,
    lockVersion,
  );
  revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
  return result;
}

export async function restoreSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.restore(
    { actorId: actor.id, institutionId: membership.institutionId, agentId },
    skillId,
    lockVersion,
  );
  revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
  return result;
}

export async function hardDeleteSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.hardDelete(
    { actorId: actor.id, institutionId: membership.institutionId, agentId },
    skillId,
    lockVersion,
  );
  revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
  return result;
}

export async function duplicateSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.duplicate(
    { actorId: actor.id, institutionId: membership.institutionId, agentId },
    skillId,
    { name: "" },
  );
  revalidatePath(`/workspace/${institutionSlug}/agent/${agentId}`);
  return result;
}
