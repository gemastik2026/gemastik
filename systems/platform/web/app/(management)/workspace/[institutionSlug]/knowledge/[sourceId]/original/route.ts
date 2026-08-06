import { NextRequest, NextResponse } from "next/server";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sanitizeKnowledgeHtml } from "@/lib/knowledge/service";
import { createWorkspaceKnowledgeContext, loadKnowledgeSpaceForResource } from "@/lib/knowledge/context";

const bucket = "knowledge-files";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string; sourceId: string }> },
) {
  const { institutionSlug, sourceId } = await params;
  const context = createWorkspaceKnowledgeContext(await requireInstitutionAdmin(institutionSlug), institutionSlug);
  let space;
  try {
    space = await loadKnowledgeSpaceForResource({ context, sourceId });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const supabase = createAdminSupabase();
  const { data: source } = await supabase
    .from("knowledge_sources")
    .select("id, kind, mime_type, storage_path")
    .eq("id", sourceId)
    .eq("knowledge_space_id", space.id)
    .eq("is_active", true)
    .maybeSingle();

  if (!source || !source.storage_path) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (source.mime_type !== "text/html") {
    const { data: signed } = await supabase.storage
      .from(bucket)
      .createSignedUrl(source.storage_path, 60);

    if (!signed?.signedUrl) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.redirect(signed.signedUrl);
  }

  const { data: blob } = await supabase.storage
    .from(bucket)
    .download(source.storage_path);

  if (!blob) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const html = await blob.text();
  const sanitized = sanitizeKnowledgeHtml(html);

  return new NextResponse(sanitized, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'none'; img-src 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
    },
  });
}
