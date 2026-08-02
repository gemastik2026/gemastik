import { NextRequest, NextResponse } from "next/server";
import { PRIVATE_NO_STORE_HEADERS, apiErrorResponse, assertSameOriginMutation, emptyMutationSchema, readBoundedJson, uuidSchema } from "@/lib/api/request";
import { requireApiPlatformAdmin } from "@/lib/api/auth";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { createScrapeJobsFromMapSelections, mutateScrapeJob, reviewScrapeJob } from "@/lib/web-scraping/job-service";
import { mapSelectionSchema, reviewScrapeResultsSchema } from "@/lib/web-scraping/job-schema";

export async function platformJobAction(request: NextRequest, jobId: string, action: "retry" | "cancel" | "fail") {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    emptyMutationSchema.parse(await readBoundedJson(request, 64 * 1024));
    const job = await mutateScrapeJob({ context: createPlatformKnowledgeContext(actor), actorId: actor.id, jobId: uuidSchema.parse(jobId), action, idempotencyKey: parseIdempotencyKey(request.headers) });
    return NextResponse.json(job, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) { return apiErrorResponse(error); }
}

export async function platformReviewAction(request: NextRequest, jobId: string) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    const body = await readBoundedJson(request, 64 * 1024);
    reviewScrapeResultsSchema.parse(body);
    const job = await reviewScrapeJob({ context: createPlatformKnowledgeContext(actor), actorId: actor.id, jobId: uuidSchema.parse(jobId), idempotencyKey: parseIdempotencyKey(request.headers), body });
    return NextResponse.json(job, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) { return apiErrorResponse(error); }
}

export async function platformSelectionAction(request: NextRequest, jobId: string) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    const body = await readBoundedJson(request, 64 * 1024);
    mapSelectionSchema.parse(body);
    const result = await createScrapeJobsFromMapSelections({ context: createPlatformKnowledgeContext(actor), actorId: actor.id, jobId: uuidSchema.parse(jobId), idempotencyKey: parseIdempotencyKey(request.headers), body });
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) { return apiErrorResponse(error); }
}
