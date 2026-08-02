import "server-only";

import { NextRequest, NextResponse } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiErrorResponse,
  assertSameOriginMutation,
  emptyMutationSchema,
  readBoundedJson,
  uuidSchema,
} from "@/lib/api/request";
import { requireApiInstitutionAdmin } from "@/lib/api/auth";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { requestKnowledgePublication } from "@/lib/knowledge/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PublicationRouteContext = {
  params: Promise<{ institutionSlug: string; sourceId: string }>;
};

export async function POST(request: NextRequest, context: PublicationRouteContext) {
  try {
    const { institutionSlug, sourceId } = await context.params;
    assertSameOriginMutation(request);
    const { actor } = await requireApiInstitutionAdmin(institutionSlug);
    emptyMutationSchema.parse(await readBoundedJson(request, 64 * 1024));
    const result = await requestKnowledgePublication({
      slug: institutionSlug,
      actorId: actor.id,
      sourceId: uuidSchema.parse(sourceId),
      action: "unpublish",
      idempotencyKey: parseIdempotencyKey(request.headers),
    });
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
