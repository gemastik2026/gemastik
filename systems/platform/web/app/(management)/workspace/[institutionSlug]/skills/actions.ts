"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { getSkillCollection, getSkillTarget } from "@/lib/skills/queries";
import {
  duplicateSkillInApi,
  hardDeleteSkillInApi,
} from "@/lib/skills/api-client";
import { apiServerRequest } from "@/lib/api/server-request";

function revalidateWorkspaceSkills(institutionSlug: string) {
  revalidatePath(`/workspace/${institutionSlug}`);
  revalidatePath(`/workspace/${institutionSlug}/skills`);
}

export async function loadSkillCollectionAction(institutionSlug: string) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  return getSkillCollection({
    management,
    ownerFilter: { kind: "institution", institutionId: management.scope.institutionId },
    cursor: null,
  });
}

async function changePublication(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
  status: "published" | "unpublished",
) {
  await requireInstitutionManagementContext(institutionSlug);
  const result = await apiServerRequest<{ lock_version?: number }>(
    `/api/workspaces/${institutionSlug}/skills/${skillId}/publication`,
    { method: "POST", body: { expectedLockVersion: lockVersion, status } },
  );
  if (result.ok) revalidateWorkspaceSkills(institutionSlug);
  return {
    status: result.ok
      ? "success"
      : result.status === 409
        ? "conflict"
        : "unknown",
    skillId,
    lockVersion: result.data?.lock_version ?? lockVersion,
  };
}

export async function publishSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  return changePublication(institutionSlug, skillId, lockVersion, "published");
}

export async function unpublishSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  return changePublication(institutionSlug, skillId, lockVersion, "unpublished");
}

async function changeLifecycle(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
  action: "archive" | "restore",
) {
  await requireInstitutionManagementContext(institutionSlug);
  const result = await apiServerRequest<{ lock_version?: number }>(
    `/api/workspaces/${institutionSlug}/skills/${skillId}/${action}`,
    { method: "POST", body: { expectedLockVersion: lockVersion } },
  );
  if (result.ok) revalidateWorkspaceSkills(institutionSlug);
  return {
    status: result.ok ? "success" : result.status === 409 ? "conflict" : "unknown",
    skillId,
    lockVersion: result.data?.lock_version ?? lockVersion,
  };
}

export async function archiveSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  return changeLifecycle(institutionSlug, skillId, lockVersion, "archive");
}

export async function restoreSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  return changeLifecycle(institutionSlug, skillId, lockVersion, "restore");
}

export async function hardDeleteSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const target = await getSkillTarget({ management, skillId });
  const result = await hardDeleteSkillInApi(management, skillId, lockVersion);
  if (result.status === "success") revalidateWorkspaceSkills(institutionSlug);
  return {
    status: result.status === "success" ? "success" : result.status,
    skillId,
    lockVersion: target.skill.lockVersion,
  };
}

export async function duplicateSkillAction(
  institutionSlug: string,
  skillId: string,
  lockVersion: number,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const result = await duplicateSkillInApi(management, skillId, {
    expectedLockVersion: lockVersion,
  });
  if (result.status === "success") revalidateWorkspaceSkills(institutionSlug);
  return {
    status: result.status === "success" ? "success" : result.status,
    skillId: result.status === "success" ? result.skillId : skillId,
    lockVersion: result.status === "success" ? result.lockVersion : lockVersion,
  };
}
