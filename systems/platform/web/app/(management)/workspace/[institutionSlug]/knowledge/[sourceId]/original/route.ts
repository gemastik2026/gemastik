import { NextRequest, NextResponse } from "next/server";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sanitizeKnowledgeHtml } from "@/lib/knowledge/service";
import { GLOBAL_KNOWLEDGE_SPACE_ID } from "@/lib/knowledge/context";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string; sourceId: string }> },
) {
  const { institutionSlug, sourceId } = await params;

  await requireInstitutionAdmin(institutionSlug);

  const supabase = createAdminSupabase();

  const { data: source } = await supabase
    .from("knowledge_sources")
    .select("id, kind, mime_type, storage_path")
    .eq("id", sourceId)
    .eq("knowledge_space_id", GLOBAL_KNOWLEDGE_SPACE_ID)
    .eq("is_active", true)
    .single();

  if (!source || !source.storage_path) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (source.mime_type !== "text/html") {
    const { data: signed } = await supabase.storage
      .from("knowledge-files")
      .createSignedUrl(source.storage_path, 60);

    if (!signed?.signedUrl) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.redirect(signed.signedUrl);
  }

  const { data: blob } = await supabase.storage
    .from("knowledge-files")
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
