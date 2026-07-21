"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { saveAgentDraft } from "@/lib/agents/service";
import { agentDraftSchema } from "@/lib/agents/schema";
import type { AgentDraft } from "@/lib/agents/types";
import { createAdminSupabase } from "@/lib/supabase/admin";

export async function saveAgentAction(
  institutionSlug: string,
  draft: AgentDraft,
  expectedLockVersion: number,
): Promise<{ lockVersion: number } | { code: "EDIT_CONFLICT"; message: string }> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = agentDraftSchema.parse({ ...draft, institutionId: membership.institutionId });
  try {
    const result = await saveAgentDraft({
      actorId: actor.id,
      institutionId: membership.institutionId,
      draft: parsed,
      expectedLockVersion,
    });
    revalidatePath(`/workspace/${institutionSlug}/agent/${parsed.id}`);
    revalidatePath(`/workspace/${institutionSlug}/agent`);
    return result;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "EDIT_CONFLICT") {
      return error as { code: "EDIT_CONFLICT"; message: string };
    }
    throw new Error("Draf agent tidak dapat disimpan.");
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
