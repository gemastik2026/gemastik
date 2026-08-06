import "server-only";

import { z } from "zod";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import {
  escapePostgrestLike,
  quotePostgrestValue,
  type StableCursor,
} from "@/lib/management/query";
import {
  canManageOwner,
  isTrustedManagementActorContext,
  type ManagementActorContext,
  type ResourceOwnerFilter,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import type { ResourceScope } from "@/lib/resources/scope";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type {
  SkillCollectionFilter,
  SkillSummary,
  SkillSystemRole,
} from "./types";

const systemRoleSchema = z.union([
  z.literal("skill_creator_workflow"),
  z.null(),
]);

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

type SkillRow = {
  id: string;
  agent_id: string;
  name: string;
  description: string | null;
  publication_status: string | null;
  archived_at: string | null;
  package_revision_id: string | null;
  lock_version: number | null;
  updated_at: string;
  system_role: string | null;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

type QueryResult<T> = { data: T; error: { message: string } | null };
type LooseQuery = {
  eq(column: string, value: unknown): LooseQuery;
  is(column: string, value: null): LooseQuery;
  not(column: string, operator: string, value: unknown): LooseQuery;
  ilike(column: string, value: string): LooseQuery;
  in(column: string, values: string[]): LooseQuery;
  or(expression: string): LooseQuery;
  order(column: string, options?: { ascending: boolean }): LooseQuery;
  limit(count: number): LooseQuery;
  maybeSingle(): Promise<QueryResult<SkillRow | null>>;
  then<TResult1 = QueryResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: QueryResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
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

function ownerSummary(
  row: SkillRow,
  institutions: Map<string, InstitutionRow>,
): ResourceOwnerSummary {
  if (row.owner_scope === "platform") {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  const institution = row.institution_id
    ? institutions.get(row.institution_id)
    : undefined;
  if (!row.institution_id || !institution) throw new Error("RESOURCE_OWNER_INVALID");
  return {
    ownerScope: "institution",
    institutionId: row.institution_id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  };
}

function mapSkill(
  row: SkillRow,
  institutions: Map<string, InstitutionRow>,
): SkillSummary {
  return {
    id: row.id,
    agentId: GLOBAL_AGENT_ID,
    name: row.name,
    description: row.description ?? "",
    publicationStatus: (row.publication_status ?? "unpublished") as "published" | "unpublished",
    archivedAt: row.archived_at,
    activePackageRevisionId: row.package_revision_id ?? "",
    lockVersion: row.lock_version ?? 1,
    updatedAt: row.updated_at,
    systemRole: (row.system_role == null
      ? null
      : systemRoleSchema.parse(row.system_role)) as SkillSystemRole | null,
    owner: ownerSummary(row, institutions),
  };
}

function createSupabaseSkillQueryPort(): SkillQueryPort {
  const supabase = createAdminSupabase();

  async function loadInstitutions(rows: SkillRow[]): Promise<Map<string, InstitutionRow>> {
    const ids = [...new Set(rows.flatMap((row) => row.institution_id ? [row.institution_id] : []))];
    if (ids.length === 0) return new Map();
    const query = supabase.from("institutions").select("id,slug,name,status").in("id", ids);
    const { data, error } = await query;
    if (error) throw new Error("Pemilik Skill tidak dapat dimuat.");
    return new Map((data as InstitutionRow[]).map((row) => [row.id, row]));
  }

  async function mapRows(rows: SkillRow[]): Promise<SkillSummary[]> {
    const institutions = await loadInstitutions(rows);
    return rows.map((row) => mapSkill(row, institutions));
  }

  return {
    async list(input) {
      let request = supabase
        .from("skills")
        .select("id,agent_id,name,description,publication_status,archived_at,package_revision_id,lock_version,updated_at,system_role,owner_scope,institution_id")
        .eq("agent_id", GLOBAL_AGENT_ID) as unknown as LooseQuery;

      if (input.ownerFilter.kind === "platform") {
        request = request.eq("owner_scope", "platform").is("institution_id", null);
      } else if (input.ownerFilter.kind === "institution") {
        request = request
          .eq("owner_scope", "institution")
          .eq("institution_id", input.ownerFilter.institutionId);
      }
      if (input.search) {
        request = request.ilike("name", `%${escapePostgrestLike(input.search.slice(0, 120))}%`);
      }
      if (input.status === "published" || input.status === "unpublished") {
        request = request.eq("publication_status", input.status).is("archived_at", null);
      } else if (input.status === "archived") {
        request = request.not("archived_at", "is", null);
      }
      if (input.cursor) {
        const operator = input.cursor.direction === "previous" ? "lt" : "gt";
        const value = quotePostgrestValue(input.cursor.value);
        request = request.or(
          `name.${operator}.${value},and(name.eq.${value},id.${operator}.${input.cursor.id})`,
        );
      }
      const backwards = input.cursor?.direction === "previous";
      const { data, error } = await request
        .order("name", { ascending: !backwards })
        .order("id", { ascending: !backwards })
        .limit(51);
      if (error) throw new Error("Koleksi skill tidak dapat dimuat.");
      return mapRows((data ?? []) as SkillRow[]);
    },

    async findTarget(skillId) {
      const request = supabase
        .from("skills")
        .select("id,agent_id,name,description,publication_status,archived_at,package_revision_id,lock_version,updated_at,system_role,owner_scope,institution_id")
        .eq("id", z.uuid().parse(skillId))
        .eq("agent_id", GLOBAL_AGENT_ID) as unknown as LooseQuery;
      const { data, error } = await request.maybeSingle();
      if (error) throw new Error("Target Skill tidak dapat dimuat.");
      if (!data) return null;
      const [mapped] = await mapRows([data]);
      return mapped ?? null;
    },
  };
}

export async function getSkillCollection(
  input: SkillCollectionInput,
  port: SkillQueryPort = createSupabaseSkillQueryPort(),
): Promise<{ skills: SkillSummary[] }> {
  const ownerFilter = effectiveOwnerFilter(input.management, input.ownerFilter);
  const skills = await port.list({
    ownerFilter,
    search: input.search,
    status: input.status,
    cursor: input.cursor,
  });
  return { skills };
}

export async function getSkillTarget(
  input: { management: ManagementActorContext; skillId: string },
  port: SkillQueryPort = createSupabaseSkillQueryPort(),
): Promise<SkillTarget> {
  if (!isTrustedManagementActorContext(input.management)) {
    throw new Error("RESOURCE_NOT_FOUND");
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
  const { data, error } = await createAdminSupabase()
    .from("institutions")
    .select("id,slug,name,status")
    .order("name", { ascending: true });
  if (error) throw new Error("Daftar pemilik Skill tidak dapat dimuat.");
  return ((data ?? []) as InstitutionRow[]).map((institution) => ({
    ownerScope: "institution" as const,
    institutionId: institution.id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  }));
}
