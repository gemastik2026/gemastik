import "server-only";

import { NextRequest, NextResponse } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiErrorResponse,
  assertSameOriginMutation,
  readBoundedJson,
  uuidSchema,
} from "@/lib/api/request";
import { requireApiInstitutionAdmin } from "@/lib/api/auth";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { reviewScrapeResultsSchema } from "@/lib/web-scraping/job-schema";
import { reviewScrapeJob } from "@/lib/web-scraping/job-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type JobRouteContext = {
  params: Promise<{ institutionSlug: string; jobId: string }>;
};

export async function POST(request: NextRequest, context: JobRouteContext) {
  try {
    const { institutionSlug, jobId } = await context.params;
    assertSameOriginMutation(request);
    const { actor } = await requireApiInstitutionAdmin(institutionSlug);
    const body = await readBoundedJson(request, 64 * 1024);
    reviewScrapeResultsSchema.parse(body);
    const job = await reviewScrapeJob({
      slug: institutionSlug,
      actorId: actor.id,
      jobId: uuidSchema.parse(jobId),
      idempotencyKey: parseIdempotencyKey(request.headers),
      body,
    });
    return NextResponse.json(job, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
