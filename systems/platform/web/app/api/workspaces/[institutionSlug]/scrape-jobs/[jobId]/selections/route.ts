import "server-only";

import { type NextRequest, NextResponse } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiErrorResponse,
  assertSameOriginMutation,
  readBoundedJson,
  uuidSchema,
} from "@/lib/api/request";
import { requireApiInstitutionAdmin } from "@/lib/api/auth";
import { revalidateResourcePortals } from "@/lib/api/resource-revalidation";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { mapSelectionSchema } from "@/lib/web-scraping/job-schema";
import { createScrapeJobsFromMapSelections } from "@/lib/web-scraping/job-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type JobRouteContext = {
  params: Promise<{ institutionSlug: string; jobId: string }>;
};

export async function POST(request: NextRequest, context: JobRouteContext) {
  try {
    const { institutionSlug, jobId } = await context.params;
    assertSameOriginMutation(request);
    const { actor, membership } = await requireApiInstitutionAdmin(institutionSlug);
    const body = await readBoundedJson(request, 64 * 1024);
    mapSelectionSchema.parse(body);
    const result = await createScrapeJobsFromMapSelections({
      slug: institutionSlug,
      actorId: actor.id,
      jobId: uuidSchema.parse(jobId),
      idempotencyKey: parseIdempotencyKey(request.headers),
      body,
    });
    revalidateResourcePortals({
      domain: "scraping",
      scope: { kind: "institution", institutionId: membership.institutionId, institutionSlug },
      resourceId: uuidSchema.parse(jobId),
    });
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
