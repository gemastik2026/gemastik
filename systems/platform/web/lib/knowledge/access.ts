import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  GLOBAL_KNOWLEDGE_SPACE_ID,
  isTrustedKnowledgeAuthorizationContext,
  type KnowledgeAuthorizationContext,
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
    knowledge_space_id: typeof GLOBAL_KNOWLEDGE_SPACE_ID;
    is_active: boolean;
    kind: KnowledgeSourceKind;
  } | null;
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
  if (input.sourceId) {
    const sourceId = sourceIdSchema.parse(input.sourceId);
    let request = supabase
      .from("knowledge_sources")
      .select("id,knowledge_space_id,is_active,kind")
      .eq("id", sourceId)
      .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID);
    if (input.requireActiveSource) {
      request = request.eq("is_active", true);
    }
    const { data: sourceRow, error: sourceError } = await request.maybeSingle();
    const scopedSource = sourceRow as unknown as KnowledgeAdminAccessResult["source"];
    if (
      sourceError
      || !scopedSource
      || scopedSource.knowledge_space_id !== GLOBAL_KNOWLEDGE_SPACE_ID
    ) {
      throw new Error("Sumber tidak ditemukan.");
    }
    source = {
      id: scopedSource.id,
      knowledge_space_id: scopedSource.knowledge_space_id,
      is_active: scopedSource.is_active,
      kind: scopedSource.kind,
    };
  }

  return { supabase, source };
}
