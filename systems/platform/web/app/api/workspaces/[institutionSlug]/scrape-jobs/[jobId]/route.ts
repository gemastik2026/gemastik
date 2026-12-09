import "server-only";

import { type NextRequest, NextResponse } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiErrorResponse,
  assertSameOriginMutation,
  uuidSchema,
} from "@/lib/api/request";
import { requireApiInstitutionAdmin } from "@/lib/api/auth";
import { revalidateResourcePortals } from "@/lib/api/resource-revalidation";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { scrapeJobDetailQuerySchema } from "@/lib/web-scraping/job-schema";
import { mutateScrapeJob } from "@/lib/web-scraping/job-service";
import { getScrapeJobDetail, loadResultArtifact } from "@/lib/web-scraping/queries";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type JobRouteContext = {
  params: Promise<{ institutionSlug: string; jobId: string }>;
};

export async function GET(request: NextRequest, context: JobRouteContext) {
  try {
    const { institutionSlug, jobId } = await context.params;
    const authorized = await requireApiInstitutionAdmin(institutionSlug);
    const knowledgeContext = createWorkspaceKnowledgeContext(authorized, institutionSlug);
    const query = scrapeJobDetailQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const parsedJobId = uuidSchema.parse(jobId);
    if (query.resultId !== null && query.artifact !== null) {
      return await loadResultArtifact({
        context: knowledgeContext,
        jobId: parsedJobId,
        resultId: query.resultId,
        artifact: query.artifact,
      });
    }
    const detail = await getScrapeJobDetail({
      context: knowledgeContext,
      jobId: parsedJobId,
      query,
    });
    if (!detail) {
      return NextResponse.json(
        { error: "WEB_SCRAPE_JOB_NOT_FOUND" },
        { status: 404, headers: PRIVATE_NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(detail, {
      headers: PRIVATE_NO_STORE_HEADERS,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest, context: JobRouteContext) {
  try {
    const { institutionSlug, jobId } = await context.params;
    assertSameOriginMutation(request);
    const { actor, membership } = await requireApiInstitutionAdmin(institutionSlug);
    const idempotencyKey = parseIdempotencyKey(request.headers);
    const job = await mutateScrapeJob({
      slug: institutionSlug,
      actorId: actor.id,
      jobId: uuidSchema.parse(jobId),
      action: "delete",
      idempotencyKey,
    });
    revalidateResourcePortals({
      domain: "scraping",
      scope: { kind: "institution", institutionId: membership.institutionId, institutionSlug },
      resourceId: uuidSchema.parse(jobId),
    });
    if (job === null) {
      return new NextResponse(null, {
        status: 204,
        headers: PRIVATE_NO_STORE_HEADERS,
      });
    }
    return NextResponse.json(job, {
      headers: PRIVATE_NO_STORE_HEADERS,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
