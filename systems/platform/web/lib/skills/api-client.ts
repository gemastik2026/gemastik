import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";
import { DEFAULT_PAGE_SIZE, type PageMeta } from "@/lib/management/pagination";
import type {
  ManagementActorContext,
  ResourceOwnerFilter,
} from "@/lib/resources/management-context";
import type { ResourceScope } from "@/lib/resources/scope";
import type {
  SkillCollectionFilter,
  SkillCommitResult,
  SkillSummary,
  SkillValidationResult,
  SkillWorkingFile,
} from "./types";

type SkillDetailResponse = {
  skill: SkillSummary;
  editor: {
    source: string;
    skillId: string | null;
    packageId: string | null;
    packageRevisionId: string | null;
    expectedLockVersion: number;
    activePath: string;
    files: Array<{
      id: string;
      path: string;
      mimeType: string;
      byteSize: number;
      checksum: string;
      isText: boolean;
      text: string | null;
      stagedFileToken: string | null;
    }>;
    validation: SkillValidationResult;
  };
};

function skillsBase(management: ManagementActorContext): string {
  return management.kind === "platform_admin"
    ? "/api/platform/skills"
    : `/api/workspaces/${management.scope.institutionSlug}/skills`;
}

function detailScope(
  management: ManagementActorContext,
  ownerScope: string,
  institutionId: string | null,
  institutionSlug: string | null,
): ResourceScope {
  if (ownerScope === "platform") return { kind: "platform" };
  if (!institutionId) throw new Error("RESOURCE_NOT_FOUND");
  if (management.kind === "institution_admin" && institutionId !== management.scope.institutionId) {
    throw new Error("RESOURCE_NOT_FOUND");
  }
  const slug =
    management.kind === "institution_admin" ? management.scope.institutionSlug : institutionSlug;
  if (!slug) throw new Error("RESOURCE_NOT_FOUND");
  return { kind: "institution", institutionId, institutionSlug: slug };
}

export async function getSkillCollectionFromApi(
  management: ManagementActorContext,
  filters: {
    ownerFilter: ResourceOwnerFilter;
    search?: string;
    status?: SkillCollectionFilter;
    page?: number;
    pageSize?: number;
  },
): Promise<{ skills: SkillSummary[] } & PageMeta> {
  const params = new URLSearchParams();
  const page = filters.page ?? 1;
  const pageSize = filters.pageSize ?? DEFAULT_PAGE_SIZE;
  if (management.kind === "platform_admin") {
    params.set("mode", "numbered");
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    if (filters.ownerFilter.kind === "platform") params.set("owner", "platform");
    else if (filters.ownerFilter.kind === "institution") {
      params.set("owner", filters.ownerFilter.institutionId);
    }
  }
  if (filters.search) params.set("search", filters.search);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  const suffix = params.size ? `?${params.toString()}` : "";
  const result = await apiServerRequest<{
    skills?: SkillSummary[];
    items?: SkillSummary[];
    page?: number;
    pageSize?: number;
    totalItems?: number;
    totalPages?: number;
  }>(`${skillsBase(management)}${suffix}`);
  if (!result.ok || !result.data) throw new Error("Koleksi skill tidak dapat dimuat.");
  const skills = result.data.skills ?? result.data.items ?? [];
  return {
    skills,
    page: result.data.page ?? page,
    pageSize: result.data.pageSize ?? pageSize,
    totalItems: result.data.totalItems ?? skills.length,
    totalPages: result.data.totalPages ?? (skills.length > 0 ? 1 : 0),
  };
}

export async function getSkillTargetFromApi(
  management: ManagementActorContext,
  skillId: string,
): Promise<{ skill: SkillSummary; targetScope: ResourceScope; detail: SkillDetailResponse }> {
  const result = await apiServerRequest<SkillDetailResponse>(
    `${skillsBase(management)}/${skillId}`,
  );
  if (!result.ok || !result.data) throw new Error("RESOURCE_NOT_FOUND");
  const scope = detailScope(
    management,
    result.data.skill.owner.ownerScope,
    result.data.skill.owner.institutionId,
    result.data.skill.owner.institutionSlug,
  );
  return { skill: result.data.skill, targetScope: scope, detail: result.data };
}

export async function validateSkillFromApi(
  management: ManagementActorContext,
  files: SkillWorkingFile[],
): Promise<SkillValidationResult> {
  const result = await apiServerRequest<{ validation: SkillValidationResult }>(
    `${skillsBase(management)}/validate`,
    {
      method: "POST",
      body: {
        files: files.map((file) => ({
          id: file.id,
          path: file.path,
          mimeType: file.mimeType,
          byteSize: file.byteSize,
          checksum: file.checksum,
          isText: file.isText,
          text: file.text,
        })),
      },
    },
  );
  if (!result.ok || !result.data) {
    return {
      status: "invalid",
      errors: [
        {
          code: result.error ?? "VALIDATION_FAILED",
          message: "Validasi tidak tersedia.",
          path: null,
        },
      ],
      warnings: [],
    };
  }
  return result.data.validation;
}

export async function saveSkillToApi(
  management: ManagementActorContext,
  input: {
    skillId: string | null;
    expectedLockVersion: number;
    source: string;
    ownerInstitutionId?: string | null;
    files: SkillWorkingFile[];
  },
): Promise<SkillCommitResult> {
  const result = await apiServerRequest<SkillCommitResult>(
    input.skillId ? `${skillsBase(management)}/${input.skillId}/revisions` : skillsBase(management),
    {
      method: "POST",
      body: {
        expectedLockVersion: input.expectedLockVersion,
        source: input.source,
        ownerInstitutionId: input.ownerInstitutionId ?? null,
        files: input.files.map((file) => ({
          id: file.id,
          path: file.path,
          mimeType: file.mimeType,
          byteSize: file.byteSize,
          checksum: file.checksum,
          isText: file.isText,
          text: file.text,
        })),
      },
    },
  );
  if (!result.ok || !result.data) {
    return { status: "unavailable", message: result.error ?? "Skill tidak dapat disimpan." };
  }
  return result.data;
}

export async function duplicateSkillInApi(
  management: ManagementActorContext,
  skillId: string,
  input: { name?: string; expectedLockVersion?: number },
): Promise<SkillCommitResult> {
  const result = await apiServerRequest<SkillCommitResult>(
    `${skillsBase(management)}/${skillId}/duplicate`,
    { method: "POST", body: input },
  );
  if (!result.ok || !result.data) {
    return { status: "unavailable", message: result.error ?? "Skill tidak dapat diduplikasi." };
  }
  return result.data;
}

export async function hardDeleteSkillInApi(
  management: ManagementActorContext,
  skillId: string,
  expectedLockVersion: number,
): Promise<{ status: "success" | "conflict" | "unavailable"; message?: string }> {
  const result = await apiServerRequest<{ deleted: boolean }>(
    `${skillsBase(management)}/${skillId}`,
    { method: "DELETE", body: { expectedLockVersion } },
  );
  if (result.ok) return { status: "success" };
  if (result.status === 409)
    return { status: "conflict", message: "Skill telah diubah oleh pengguna lain." };
  return { status: "unavailable", message: result.error ?? "Skill tidak dapat dihapus." };
}
