import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { Reference } from "./contracts";

type CitationInput = {
  references: Reference[];
};

type CitationMapping = {
  document_key: string;
  knowledge_space_id: string;
  agent_id: string;
  state: string;
  source_id: string;
  revision_id: string;
  content_checksum: string;
  knowledge_space: {
    owner_scope: string;
    institution_id: string | null;
    institutions: { status: string } | null;
  };
  source: {
    id: string;
    knowledge_space_id: string;
    title: string;
    kind: "url" | "file" | "text" | "web";
    source_url: string | null;
    storage_path: string | null;
    serving_state: string;
  };
  revision: { id: string; knowledge_space_id: string; serving_state: string; title_snapshot: string | null };
};

const spaceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function replicaIdentity(row: Pick<CitationMapping, "source_id" | "revision_id" | "content_checksum">) {
  return `${row.source_id}:${row.revision_id}:${row.content_checksum}`;
}

/** Requires the mapping, source, and revision to share one real Knowledge Space
 * id (UUID) and the singleton global Agent. The legacy text "global" singleton
 * is never citable. */
function sameSpaceIdentity(row: CitationMapping) {
  return row.agent_id === GLOBAL_AGENT_ID
    && spaceIdPattern.test(row.knowledge_space_id)
    && row.source.knowledge_space_id === row.knowledge_space_id
    && row.revision.knowledge_space_id === row.knowledge_space_id;
}

function isDirectlyCitable(row: CitationMapping) {
  if (
    !sameSpaceIdentity(row) ||
    !["serving", "pending_deactivation"].includes(row.source.serving_state)
  ) return false;
  if (row.state === "serving") return row.revision.serving_state === "serving";
  return row.state === "deleting" && ["serving", "not_serving", "deactivated"].includes(row.revision.serving_state);
}

/** Eligibility is Platform owner or institution owner with institutions.status=active. */
function isEligibleOwner(row: CitationMapping) {
  const space = row.knowledge_space;
  if (!space) return false;
  if (space.owner_scope === "platform") return space.institution_id === null;
  return space.institution_id !== null
    && space.institutions?.status === "active";
}

export async function projectCitations(
  supabase: SupabaseClient<Database>,
  input: CitationInput,
) {
  const keys = [...new Set(input.references.map((reference) => reference.documentKey))];
  const { data, error } = await supabase
    .from("lightrag_document_mappings")
    .select(`
      document_key,knowledge_space_id,agent_id,state,source_id,revision_id,content_checksum,
      knowledge_space:knowledge_spaces!inner(owner_scope,institution_id,institutions(status)),
      source:knowledge_sources!inner(id,knowledge_space_id,title,kind,source_url,storage_path,serving_state),
      revision:knowledge_source_revisions!inner(id,knowledge_space_id,serving_state,title_snapshot)
    `)
    .eq("agent_id", GLOBAL_AGENT_ID)
    .in("document_key", keys);
  if (error) throw error;
  const byKey = new Map((data ?? []).map((row) => [row.document_key, row as CitationMapping]));
  if (byKey.size !== keys.length) {
    throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
      code: "REFERENCE_SCOPE_MISMATCH",
    });
  }

  const unresolved = [...byKey.values()].filter(
    (row) => !isDirectlyCitable(row) || !isEligibleOwner(row),
  );
  if (unresolved.length) {
    // Inactive-institution and cross-scoped owners leave the runtime entirely.
    if (unresolved.some((row) => !isEligibleOwner(row))) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
    // Some earlier adapter builds can retain a processing document ID after a
    // replacement mapping for the identical revision has become serving. It is
    // safe to project only that exact replica; every other non-serving or
    // cross-scoped reference remains a hard failure.
    if (unresolved.some((row) => !["pending", "processing", "deleted"].includes(row.state))) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
    const { data: servingReplicas, error: replicaError } = await supabase
      .from("lightrag_document_mappings")
      .select("source_id,revision_id,content_checksum")
      .eq("agent_id", GLOBAL_AGENT_ID)
      .eq("state", "serving");
    if (replicaError) throw replicaError;
    const servingIdentities = new Set(
      (servingReplicas ?? []).map((row) => replicaIdentity(row as Pick<CitationMapping, "source_id" | "revision_id" | "content_checksum">)),
    );
    if (unresolved.some((row) => !servingIdentities.has(replicaIdentity(row)))) {
      throw Object.assign(new Error("REFERENCE_SCOPE_MISMATCH"), {
        code: "REFERENCE_SCOPE_MISMATCH",
      });
    }
  }

  return input.references.map((reference) => {
    const row = byKey.get(reference.documentKey)!;
    return {
      sourceId: row.source.id,
      title: row.revision.title_snapshot ?? row.source.title,
      location: row.source.kind === "url"
        ? { type: "url", url: row.source.source_url }
        : { type: "file" },
    };
  });
}
