import "server-only";
import { type NextRequest, NextResponse } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiErrorResponse,
  assertSameOriginMutation,
  readBoundedJson,
} from "@/lib/api/request";
import { requireApiPlatformAdmin } from "@/lib/api/auth";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { revalidateResourcePortalsFromOwner } from "@/lib/api/resource-revalidation";
import {
  createPlatformKnowledgeContext,
  createPlatformKnowledgeContextForTarget,
} from "@/lib/knowledge/context";
import { resolvePlatformOwnerTarget } from "@/lib/resources/owner-target";
import { createScrapeJob } from "@/lib/web-scraping/job-service";
import { getScrapeJobCollection } from "@/lib/web-scraping/queries";
import { scrapeJobListQuerySchema } from "@/lib/web-scraping/job-schema";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  try {
    assertSameOriginMutation(request);
    const actor = await requireApiPlatformAdmin();
    const body = await readBoundedJson(request, 64 * 1024);
    const record =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    const target = await resolvePlatformOwnerTarget(actor, record?.owner ?? { kind: "platform" });
    const context = createPlatformKnowledgeContextForTarget(actor, target);
    const scrapeBody = record
      ? Object.fromEntries(Object.entries(record).filter(([key]) => key !== "owner"))
      : body;
    const job = await createScrapeJob({
      context,
      actorId: actor.id,
      idempotencyKey: parseIdempotencyKey(request.headers),
      body: scrapeBody,
    });
    revalidateResourcePortalsFromOwner({
      domain: "scraping",
      owner: job.owner,
      resourceId: job.id,
    });
    return NextResponse.json(job, { status: 201, headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
export async function GET(request: NextRequest) {
  try {
    const actor = await requireApiPlatformAdmin();
    const query = scrapeJobListQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const page = await getScrapeJobCollection({
      context: createPlatformKnowledgeContext(actor),
      query: { ...query, page: query.page ?? (query.mode === "numbered" ? 1 : undefined) },
    });
    return NextResponse.json(page, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
