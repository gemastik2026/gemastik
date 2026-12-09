import "server-only";

import {
  canManageOwner,
  isTrustedManagementActorContext,
  type ManagementActorContext,
  type ResourceOwnerFilter,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import type { ResourceScope } from "@/lib/resources/scope";
import { apiServerRequest } from "@/lib/api/server-request";
import type { StableCursor } from "@/lib/management/query";
import {
  getSkillCollectionFromApi,
  getSkillTargetFromApi,
} from "./api-client";
import type { SkillCollectionFilter, SkillSummary } from "./types";

export type SkillCollectionInput = {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  search?: string;
  status?: SkillCollectionFilter;
  cursor: StableCursor | null;
};

export type SkillTarget = {
  skill: SkillSummary;
  targetScope: ResourceScope;
};

export type SkillQueryPort = {
  list(input: {
    ownerFilter: ResourceOwnerFilter;
    search?: string;
    status?: SkillCollectionFilter;
    cursor: StableCursor | null;
  }): Promise<SkillSummary[]>;
  findTarget(skillId: string): Promise<SkillSummary | null>;
};

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

function effectiveOwnerFilter(
  management: ManagementActorContext,
  requested: ResourceOwnerFilter,
): ResourceOwnerFilter {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  return management.kind === "platform_admin"
    ? requested
    : { kind: "institution", institutionId: management.scope.institutionId };
}

function targetScope(owner: ResourceOwnerSummary): ResourceScope {
  if (owner.ownerScope === "platform") return { kind: "platform" };
  if (!owner.institutionId || !owner.institutionSlug) {
    throw new Error("RESOURCE_NOT_FOUND");
  }
  return {
    kind: "institution",
    institutionId: owner.institutionId,
    institutionSlug: owner.institutionSlug,
  };
}

function createApiSkillQueryPort(
  management: ManagementActorContext,
): SkillQueryPort {
  return {
    async list(input) {
      const result = await getSkillCollectionFromApi(management, {
        ownerFilter: input.ownerFilter,
        search: input.search,
        status: input.status,
      });
      return result.skills;
    },

    async findTarget(skillId) {
      try {
        const result = await getSkillTargetFromApi(management, skillId);
        return result.skill;
      } catch {
        return null;
      }
    },
  };
}

export async function getSkillCollection(
  input: SkillCollectionInput,
  port?: SkillQueryPort,
): Promise<{ skills: SkillSummary[] }> {
  const ownerFilter = effectiveOwnerFilter(input.management, input.ownerFilter);
  const queryPort = port ?? createApiSkillQueryPort(input.management);
  const skills = await queryPort.list({
    ownerFilter,
    search: input.search,
    status: input.status,
    cursor: input.cursor,
  });
  return { skills };
}

export async function getSkillTarget(
  input: { management: ManagementActorContext; skillId: string },
  port?: SkillQueryPort,
): Promise<SkillTarget> {
  if (!isTrustedManagementActorContext(input.management)) {
    throw new Error("RESOURCE_NOT_FOUND");
  }
  if (!port) {
    const result = await getSkillTargetFromApi(input.management, input.skillId);
    if (!canManageOwner(input.management, result.skill.owner)) {
      throw new Error("RESOURCE_NOT_FOUND");
    }
    return { skill: result.skill, targetScope: result.targetScope };
  }
  const skill = await port.findTarget(input.skillId);
  if (!skill || !canManageOwner(input.management, skill.owner)) {
    throw new Error("RESOURCE_NOT_FOUND");
  }
  return { skill, targetScope: targetScope(skill.owner) };
}

/** Owner filter options for the Platform Skills collection. Returns an empty
 * list for institution admins so the workspace portal never renders an owner
 * filter or selector. */
export async function getSkillOwnerFilterOptions(
  management: ManagementActorContext,
): Promise<ResourceOwnerSummary[]> {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  if (management.kind !== "platform_admin") return [];
  const result = await apiServerRequest<{ institutions: InstitutionRow[] }>(
    "/api/platform/institutions",
  );
  if (!result.ok || !result.data) {
    throw new Error("Daftar pemilik Skill tidak dapat dimuat.");
  }
  return result.data.institutions.map((institution) => ({
    ownerScope: "institution" as const,
    institutionId: institution.id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  }));
}
