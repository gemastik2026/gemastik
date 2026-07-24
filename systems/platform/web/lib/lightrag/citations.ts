import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { Reference } from "./contracts";

type CitationInput = {
  institutionId: string;
  agentId: string;
  references: Reference[];
};

export async function projectCitations(
  supabase: SupabaseClient<Database>,
  input: CitationInput,
) {
  const keys = [...new Set(input.references.map((reference) => reference.documentKey))];
  const { data, error } = await supabase
    .from("lightrag_document_mappings")
    .select(`
      document_key,institution_id,agent_id,state,
      source:knowledge_sources!inner(id,title,kind,source_url,storage_path,serving_state),
      revision:knowledge_source_revisions!inner(id,serving_state)
    `)
    .eq("institution_id", input.institutionId)
    .eq("agent_id", input.agentId)
    .in("document_key", keys)
    .in("state", ["serving", "deleting"]);
  if (error) throw error;
  const byKey = new Map((data ?? []).map((row) => [row.document_key, row]));
  if (byKey.size !== keys.length) {
    throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
      code: "REFERENCE_SCOPE_MISMATCH",
    });
  }
  return input.references.map((reference) => {
    const row = byKey.get(reference.documentKey)!;
    if (
      row.institution_id !== input.institutionId ||
      row.agent_id !== input.agentId ||
      !["serving", "pending_deactivation"].includes(row.source.serving_state) ||
      (
        row.state === "serving" &&
        row.revision.serving_state !== "serving"
      ) ||
      (
        row.state === "deleting" &&
        !["serving", "not_serving", "deactivated"].includes(
          row.revision.serving_state,
        )
      )
    ) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
    return {
      sourceId: row.source.id,
      title: row.source.title,
      location: row.source.kind === "url"
        ? { type: "url", url: row.source.source_url }
        : { type: "file" },
    };
  });
}
