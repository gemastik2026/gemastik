"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { getAgentSkillCollection } from "@/lib/agents/service";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { SkillMutationContext } from "@/lib/resources/scope";
import type { InstitutionManagementActorContext } from "@/lib/resources/management-context";
import { getSkillTarget } from "@/lib/skills/queries";
import {
  archiveSkill as archiveSkillService,
  duplicateSkill as duplicateSkillService,
  hardDeleteSkill as hardDeleteSkillService,
  publishSkill as publishSkillService,
  restoreSkill as restoreSkillService,
  unpublishSkill as unpublishSkillService,
} from "@/lib/skills/action-service";

async function workspaceSkillMutationContext(
  management: InstitutionManagementActorContext,
  skillId: string,
): Promise<SkillMutationContext> {
  const target = await getSkillTarget({ management, skillId });
  return {
    management,
    targetScope: target.targetScope,
    agentId: GLOBAL_AGENT_ID,
  };
}

function revalidateWorkspaceSkills(institutionSlug: string) {
  revalidatePath(`/workspace/${institutionSlug}`);
  revalidatePath(`/workspace/${institutionSlug}/skills`);
}

export async function loadSkillCollectionAction(institutionSlug: string) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  return getAgentSkillCollection(management, GLOBAL_AGENT_ID);
}

export async function publishSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await publishSkillService(
    { context: await workspaceSkillMutationContext(management, skillId), basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((path) => revalidatePath(path));
  revalidateWorkspaceSkills(institutionSlug);
  return { status: result.status, skillId, lockVersion };
}

export async function unpublishSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await unpublishSkillService(
    { context: await workspaceSkillMutationContext(management, skillId), basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((path) => revalidatePath(path));
  revalidateWorkspaceSkills(institutionSlug);
  return { status: result.status, skillId, lockVersion };
}

export async function archiveSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await archiveSkillService(
    { context: await workspaceSkillMutationContext(management, skillId), basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((path) => revalidatePath(path));
  revalidateWorkspaceSkills(institutionSlug);
  return { status: result.status, skillId, lockVersion };
}

export async function restoreSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await restoreSkillService(
    { context: await workspaceSkillMutationContext(management, skillId), basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((path) => revalidatePath(path));
  revalidateWorkspaceSkills(institutionSlug);
  return { status: result.status, skillId, lockVersion };
}

export async function hardDeleteSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await hardDeleteSkillService(
    { context: await workspaceSkillMutationContext(management, skillId), basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion },
  );
  result.pathsToRevalidate.forEach((path) => revalidatePath(path));
  revalidateWorkspaceSkills(institutionSlug);
  return { status: result.status, skillId, lockVersion };
}

export async function duplicateSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await duplicateSkillService(
    { context: await workspaceSkillMutationContext(management, skillId), basePath: `/workspace/${institutionSlug}` },
    { skillId, lockVersion, name: "" },
  );
  result.pathsToRevalidate.forEach((path) => revalidatePath(path));
  revalidateWorkspaceSkills(institutionSlug);
  return { status: result.status, skillId, lockVersion };
}
