import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ institutionSlug: string; agentId: string; skillId: string }> },
) {
  const { institutionSlug, agentId, skillId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    const result = await service.downloadArchive({
      institutionId: membership.institutionId,
      agentId,
      skillId,
    });

    return new Response(result.bytes as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.skill+zip",
        "Content-Disposition": `attachment; filename="${result.safeName}.skill"`,
      },
    });
  } catch {
    return new Response("Skill tidak ditemukan.", { status: 404 });
  }
}
