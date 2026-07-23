import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ institutionSlug: string; agentId: string; skillId: string; fileId: string }> },
) {
  const { institutionSlug, agentId, skillId, fileId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    const bytes = await service.readFile({
      institutionId: membership.institutionId,
      agentId,
      skillId,
      fileId,
    });

    const contentType = fileId.endsWith(".md") ? "text/markdown" : "application/octet-stream";

    return new Response(Buffer.from(bytes), {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${fileId}"`,
      },
    });
  } catch {
    return new Response("File tidak ditemukan.", { status: 404 });
  }
}
