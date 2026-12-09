import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

export async function insertInstitutionWithDefaultAgent(
  db: SupabaseClient<Database>,
  input: {
    name: string;
    slug: string;
    createdBy: string;
    agentName?: string;
  },
) {
  const institution = await db
    .from("institutions")
    .insert({
      name: input.name,
      slug: input.slug,
      created_by: input.createdBy,
    })
    .select("id")
    .single();
  if (institution.error) throw institution.error;

  const initialAgent = await db
    .from("agents")
    .select("id,name,created_by,updated_by")
    .eq("institution_id", institution.data.id)
    .single();
  if (initialAgent.error) throw initialAgent.error;
  if (initialAgent.data.name !== input.name) {
    throw new Error("Trigger agent name did not match its institution.");
  }

  let agent = initialAgent.data;
  if (input.agentName && input.agentName !== input.name) {
    const renamed = await db
      .from("agents")
      .update({ name: input.agentName, updated_by: input.createdBy })
      .eq("id", initialAgent.data.id)
      .eq("institution_id", institution.data.id)
      .select("id,name,created_by,updated_by")
      .single();
    if (renamed.error) throw renamed.error;
    agent = renamed.data;
  }

  return {
    institutionId: institution.data.id,
    agentId: agent.id,
    agentName: agent.name,
    createdBy: agent.created_by,
    updatedBy: agent.updated_by,
  };
}
