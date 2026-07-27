import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { scopeColumns, type ResourceScope } from "@/lib/resources/scope";
import type { SkillSummary } from "./types";

export async function getSkillCollection(
  scope: ResourceScope,
): Promise<{ skills: SkillSummary[] }> {
  const supabase = createAdminSupabase();
  const { ownerScope, institutionId } = scopeColumns(scope);

  let query = supabase
    .from("skills")
    .select("id, name, description, publication_status, archived_at, package_revision_id, lock_version, updated_at")
    .eq("agent_id", GLOBAL_AGENT_ID)
    .eq("owner_scope", ownerScope);

  if (institutionId) {
    query = query.eq("institution_id", institutionId);
  } else {
    query = query.is("institution_id", null);
  }

  const { data, error } = await query.order("name");
  if (error) {
    throw new Error("Koleksi skill tidak dapat dimuat.");
  }

  const skillsData = (data ?? []) as Array<{
    id: string; name: string; description: string | null;
    publication_status: string | null; archived_at: string | null;
    package_revision_id: string | null;
    lock_version: number | null; updated_at: string;
  }>;

  const skills: SkillSummary[] = skillsData.map((skill) => ({
    id: skill.id,
    agentId: GLOBAL_AGENT_ID,
    name: skill.name,
    description: skill.description ?? "",
    publicationStatus: (skill.publication_status ?? "unpublished") as "published" | "unpublished",
    archivedAt: skill.archived_at ?? null,
    activePackageRevisionId: skill.package_revision_id ?? "",
    lockVersion: skill.lock_version ?? 1,
    updatedAt: skill.updated_at,
  }));

  return { skills };
}
