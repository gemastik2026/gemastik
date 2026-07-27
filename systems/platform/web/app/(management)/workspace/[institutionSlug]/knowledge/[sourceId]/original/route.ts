import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sanitizeKnowledgeHtml } from "@/lib/knowledge/service";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ institutionSlug: string; sourceId: string }> },
) {
  const { institutionSlug, sourceId } = await params;

  const supabase = createAdminSupabase();

  const { data: institution } = await supabase
    .from("institutions")
    .select("id")
    .eq("slug", institutionSlug)
    .single();

  if (!institution) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { data: source } = await supabase
    .from("knowledge_sources")
    .select("id, kind, mime_type, storage_path")
    .eq("id", sourceId)
    .eq("institution_id", institution.id)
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
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}
