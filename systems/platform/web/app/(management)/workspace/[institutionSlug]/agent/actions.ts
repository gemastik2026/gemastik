"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { saveLiveAgentConfig, getAgentEditorData, getAgentSkillCollection } from "@/lib/agents/service";
import { getWorkspaceAgent } from "@/lib/agents/workspace-agent";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { AgentDraft } from "@/lib/agents/types";
import { agentDraftSchema } from "@/lib/agents/schema";
import { managementFailure, managementSuccess, type ManagementActionResult } from "@/lib/management/action-result";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";
import { institutionScope } from "@/lib/resources/scope";
import {
  publishSkill as publishSkillService,
  unpublishSkill as unpublishSkillService,
  archiveSkill as archiveSkillService,
  restoreSkill as restoreSkillService,
  hardDeleteSkill as hardDeleteSkillService,
  duplicateSkill as duplicateSkillService,
} from "@/lib/skills/action-service";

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
  const data = await getAgentSkillCollection(
    membership.institutionId,
    institutionSlug,
    agentId,
  );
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
    const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
    const result = await service.duplicate({
      actorId: actor.id,
      scope,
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

export async function publishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await publishSkillService(
    { context: { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID }, basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((p) => revalidatePath(p));
  return { status: result.status, skillId, lockVersion };
}

export async function unpublishSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await unpublishSkillService(
    { context: { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID }, basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((p) => revalidatePath(p));
  return { status: result.status, skillId, lockVersion };
}

export async function archiveSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await archiveSkillService(
    { context: { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID }, basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((p) => revalidatePath(p));
  return { status: result.status, skillId, lockVersion };
}

export async function restoreSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await restoreSkillService(
    { context: { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID }, basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((p) => revalidatePath(p));
  return { status: result.status, skillId, lockVersion };
}

export async function hardDeleteSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await hardDeleteSkillService(
    { context: { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID }, basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((p) => revalidatePath(p));
  return { status: result.status, skillId, lockVersion };
}

export async function duplicateSkillAction(
  institutionSlug: string,
  agentId: string,
  skillId: string,
  lockVersion: number,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await duplicateSkillService(
    { context: { actorId: actor.id, scope, agentId: GLOBAL_AGENT_ID }, basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion, name: "" },
  );
  result.pathsToRevalidate.forEach((p) => revalidatePath(p));
  return { status: result.status, skillId, lockVersion };
}
