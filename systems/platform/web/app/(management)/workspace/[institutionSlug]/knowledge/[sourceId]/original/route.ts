import { NextResponse } from "next/server";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { apiServerFetch } from "@/lib/api/server-request";
import { sanitizeKnowledgeHtml } from "@/lib/knowledge/service";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ institutionSlug: string; sourceId: string }> },
) {
  const { institutionSlug, sourceId } = await params;
  await requireInstitutionAdmin(institutionSlug);
  const response = await apiServerFetch(
    `/api/workspaces/${institutionSlug}/knowledge/${sourceId}/original`,
  );
  if (!response.ok) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  if (contentType.startsWith("text/html")) {
    return new NextResponse(sanitizeKnowledgeHtml(await response.text()), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'none'; img-src 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
      },
    });
  }
  return new NextResponse(response.body, {
    headers: {
      "content-type": contentType,
      "content-disposition": response.headers.get("content-disposition") ?? "attachment",
    },
  });
}
