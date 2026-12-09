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
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { revalidateResourcePortalsFromOwner } from "@/lib/api/resource-revalidation";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { mutateScrapeJob } from "@/lib/web-scraping/job-service";
import { getScrapeJobDetail, loadResultArtifact } from "@/lib/web-scraping/queries";
import { scrapeJobDetailQuerySchema } from "@/lib/web-scraping/job-schema";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ jobId: string }> };
export async function GET(request: NextRequest, route: Ctx) {
  try {
    const actor = await requireApiPlatformAdmin();
    const context = createPlatformKnowledgeContext(actor);
    const query = scrapeJobDetailQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const jobId = uuidSchema.parse((await route.params).jobId);
    if (query.resultId !== null && query.artifact !== null)
      return await loadResultArtifact({
        context,
        jobId,
        resultId: query.resultId,
        artifact: query.artifact,
      });
    const detail = await getScrapeJobDetail({ context, jobId, query });
    if (!detail)
      return NextResponse.json(
        { error: "WEB_SCRAPE_JOB_NOT_FOUND" },
        { status: 404, headers: PRIVATE_NO_STORE_HEADERS },
      );
    return NextResponse.json(detail, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
export async function DELETE(request: NextRequest, route: Ctx) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    emptyMutationSchema.parse(await readBoundedJson(request, 64 * 1024));
    const context = createPlatformKnowledgeContext(actor);
    const jobId = uuidSchema.parse((await route.params).jobId);
    const before = await getScrapeJobDetail({
      context,
      jobId,
      query: { cursor: null, resultId: null, artifact: null, download: false },
    });
    const job = await mutateScrapeJob({
      context,
      actorId: actor.id,
      jobId,
      action: "delete",
      idempotencyKey: parseIdempotencyKey(request.headers),
    });
    if (before)
      revalidateResourcePortalsFromOwner({
        domain: "scraping",
        owner: before.owner,
        resourceId: jobId,
      });
    return job === null
      ? new NextResponse(null, { status: 204, headers: PRIVATE_NO_STORE_HEADERS })
      : NextResponse.json(job, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
