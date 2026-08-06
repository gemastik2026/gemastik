import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  canManageKnowledgeSpace,
  isTrustedKnowledgeAuthorizationContext,
  loadKnowledgeSpaceById,
  type KnowledgeAuthorizationContext,
  type KnowledgeSpace,
} from "./context";
import { sourceIdSchema } from "./schema";
import type { KnowledgeSourceKind } from "./types";

export type KnowledgeAdminAccessInput = {
  context: KnowledgeAuthorizationContext;
  sourceId?: string;
  requireActiveSource?: boolean;
};

export type KnowledgeAdminAccessResult = {
  supabase: ReturnType<typeof createAdminSupabase>;
  source: {
    id: string;
    knowledge_space_id: string;
    is_active: boolean;
    kind: KnowledgeSourceKind;
    edit_version: number;
  } | null;
  space: KnowledgeSpace | null;
};

function assertTrustedKnowledgeContext(
  context: unknown,
): asserts context is KnowledgeAuthorizationContext {
  if (!isTrustedKnowledgeAuthorizationContext(context)) {
    throw new Error("Knowledge authorization context invalid.");
  }
}

export async function assertKnowledgeAdminAccess(
  input: KnowledgeAdminAccessInput,
): Promise<KnowledgeAdminAccessResult> {
  assertTrustedKnowledgeContext(input.context);
  const supabase = createAdminSupabase();

  let source: KnowledgeAdminAccessResult["source"] = null;
  let space: KnowledgeSpace | null = null;
  if (input.sourceId) {
    const sourceId = sourceIdSchema.parse(input.sourceId);
    let request = supabase
      .from("knowledge_sources")
      .select("id,knowledge_space_id,is_active,kind,edit_version")
      .eq("id", sourceId);
    if (input.requireActiveSource) {
      request = request.eq("is_active", true);
    }
    const { data: sourceRow, error: sourceError } = await request.maybeSingle();
    if (sourceError || !sourceRow) {
      throw new Error("Sumber tidak ditemukan.");
    }
    source = {
      id: sourceRow.id,
      knowledge_space_id: sourceRow.knowledge_space_id,
      is_active: sourceRow.is_active,
      kind: sourceRow.kind as KnowledgeSourceKind,
      edit_version: sourceRow.edit_version,
    };
    const loaded = await loadKnowledgeSpaceById(supabase, source.knowledge_space_id);
    if (!loaded || !canManageKnowledgeSpace(input.context, loaded)) {
      throw new Error("Sumber tidak ditemukan.");
    }
    space = loaded;
  }

  return { supabase, source, space };
}
