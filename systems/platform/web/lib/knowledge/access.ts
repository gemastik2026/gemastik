import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sourceIdSchema } from "./schema";
import type { KnowledgeSourceKind } from "./types";

export type KnowledgeAdminAccessInput = {
  actorId: string;
  institutionId: string;
  sourceId?: string;
  requireActiveSource?: boolean;
};

export type KnowledgeAdminAccessResult = {
  supabase: ReturnType<typeof createAdminSupabase>;
  source: {
    id: string;
    institution_id: string;
    is_active: boolean;
    kind: KnowledgeSourceKind;
  } | null;
};

export async function assertKnowledgeAdminAccess(
  input: KnowledgeAdminAccessInput,
): Promise<KnowledgeAdminAccessResult> {
  const actorId = sourceIdSchema.parse(input.actorId);
  const institutionId = sourceIdSchema.parse(input.institutionId);
  const supabase = createAdminSupabase();

  const { data: membership, error: membershipError } = await supabase
    .from("institution_members")
    .select("user_id,status,role,institutions!inner(status),profiles!inner(disabled_at)")
    .eq("user_id", actorId)
    .eq("institution_id", institutionId)
    .eq("status", "active")
    .eq("role", "institution_admin")
    .maybeSingle();
  if (membershipError || !membership
      || membership.institutions.status !== "active"
      || membership.profiles.disabled_at !== null) {
    throw new Error("Akses instansi tidak valid.");
  }

  let source: KnowledgeAdminAccessResult["source"] = null;
  if (input.sourceId) {
    const sourceId = sourceIdSchema.parse(input.sourceId);
    let request = supabase
      .from("knowledge_sources")
      .select("id,institution_id,is_active,kind")
      .eq("id", sourceId)
      .eq("institution_id", institutionId);
    if (input.requireActiveSource) {
      request = request.eq("is_active", true);
    }
    const { data: sourceRow, error: sourceError } = await request.maybeSingle();
    if (sourceError || !sourceRow) {
      throw new Error("Sumber tidak ditemukan.");
    }
    source = {
      id: sourceRow.id,
      institution_id: sourceRow.institution_id,
      is_active: sourceRow.is_active,
      kind: sourceRow.kind as KnowledgeSourceKind,
    };
  }

  return { supabase, source };
}
