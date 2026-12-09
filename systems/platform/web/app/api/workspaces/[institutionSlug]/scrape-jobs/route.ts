import "server-only";

import { type NextRequest, NextResponse } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiErrorResponse,
  assertSameOriginMutation,
  readBoundedJson,
} from "@/lib/api/request";
import { requireApiInstitutionAdmin } from "@/lib/api/auth";
import { revalidateResourcePortals } from "@/lib/api/resource-revalidation";
import { parseIdempotencyKey } from "@/lib/api/idempotency";
import { scrapeJobListQuerySchema } from "@/lib/web-scraping/job-schema";
import { createScrapeJob } from "@/lib/web-scraping/job-service";
import { getScrapeJobCollection } from "@/lib/web-scraping/queries";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ institutionSlug: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  try {
    const { institutionSlug } = await context.params;
    assertSameOriginMutation(request);
    const { actor, membership } = await requireApiInstitutionAdmin(institutionSlug);
    const idempotencyKey = parseIdempotencyKey(request.headers);
    const body = await readBoundedJson(request, 64 * 1024);
    const job = await createScrapeJob({
      slug: institutionSlug,
      actorId: actor.id,
      idempotencyKey,
      body,
    });
    revalidateResourcePortals({
      domain: "scraping",
      scope: { kind: "institution", institutionId: membership.institutionId, institutionSlug },
      resourceId: job.id,
    });
    return NextResponse.json(job, {
      status: 201,
      headers: PRIVATE_NO_STORE_HEADERS,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { institutionSlug } = await context.params;
    const authorized = await requireApiInstitutionAdmin(institutionSlug);
    const knowledgeContext = createWorkspaceKnowledgeContext(authorized, institutionSlug);
    const query = scrapeJobListQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const collection = await getScrapeJobCollection({
      context: knowledgeContext,
      query: {
        ...query,
        page: query.page ?? (query.mode === "numbered" ? 1 : undefined),
      },
    });
    return NextResponse.json(collection, {
      headers: PRIVATE_NO_STORE_HEADERS,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
