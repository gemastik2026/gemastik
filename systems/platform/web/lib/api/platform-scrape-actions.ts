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
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { revalidateResourcePortalsFromOwner } from "@/lib/api/resource-revalidation";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import {
  createScrapeJobsFromMapSelections,
  mutateScrapeJob,
  reviewScrapeJob,
} from "@/lib/web-scraping/job-service";
import { getScrapeJobDetail } from "@/lib/web-scraping/queries";
import { mapSelectionSchema, reviewScrapeResultsSchema } from "@/lib/web-scraping/job-schema";

export async function platformJobAction(
  request: NextRequest,
  jobId: string,
  action: "retry" | "cancel" | "fail",
) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    emptyMutationSchema.parse(await readBoundedJson(request, 64 * 1024));
    const context = createPlatformKnowledgeContext(actor);
    const parsedJobId = uuidSchema.parse(jobId);
    const job = await mutateScrapeJob({
      context,
      actorId: actor.id,
      jobId: parsedJobId,
      action,
      idempotencyKey: parseIdempotencyKey(request.headers),
    });
    if (job)
      revalidateResourcePortalsFromOwner({
        domain: "scraping",
        owner: job.owner,
        resourceId: parsedJobId,
      });
    return NextResponse.json(job, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function platformReviewAction(request: NextRequest, jobId: string) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    const body = await readBoundedJson(request, 64 * 1024);
    reviewScrapeResultsSchema.parse(body);
    const context = createPlatformKnowledgeContext(actor);
    const parsedJobId = uuidSchema.parse(jobId);
    const job = await reviewScrapeJob({
      context,
      actorId: actor.id,
      jobId: parsedJobId,
      idempotencyKey: parseIdempotencyKey(request.headers),
      body,
    });
    revalidateResourcePortalsFromOwner({
      domain: "scraping",
      owner: job.owner,
      resourceId: parsedJobId,
    });
    return NextResponse.json(job, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function platformSelectionAction(request: NextRequest, jobId: string) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    const body = await readBoundedJson(request, 64 * 1024);
    mapSelectionSchema.parse(body);
    const context = createPlatformKnowledgeContext(actor);
    const parsedJobId = uuidSchema.parse(jobId);
    const result = await createScrapeJobsFromMapSelections({
      context,
      actorId: actor.id,
      jobId: parsedJobId,
      idempotencyKey: parseIdempotencyKey(request.headers),
      body,
    });
    const parent = await getScrapeJobDetail({
      context,
      jobId: parsedJobId,
      query: { cursor: null, resultId: null, artifact: null, download: false },
    });
    if (parent)
      revalidateResourcePortalsFromOwner({
        domain: "scraping",
        owner: parent.owner,
        resourceId: parsedJobId,
      });
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
