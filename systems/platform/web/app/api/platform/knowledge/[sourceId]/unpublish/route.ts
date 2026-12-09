import "server-only";
import { type NextRequest, NextResponse } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiErrorResponse,
  assertSameOriginMutation,
  emptyMutationSchema,
  readBoundedJson,
  uuidSchema,
} from "@/lib/api/request";
import { requireApiPlatformAdmin } from "@/lib/api/auth";
import { revalidateKnowledgeSourcePortals } from "@/lib/api/resource-revalidation";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { requestKnowledgePublication } from "@/lib/knowledge/service";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> },
) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    emptyMutationSchema.parse(await readBoundedJson(request, 64 * 1024));
    const context = createPlatformKnowledgeContext(actor);
    const sourceId = uuidSchema.parse((await params).sourceId);
    const result = await requestKnowledgePublication({
      context,
      sourceId,
      action: "unpublish",
      idempotencyKey: parseIdempotencyKey(request.headers),
    });
    await revalidateKnowledgeSourcePortals(context, sourceId);
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
