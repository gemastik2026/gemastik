import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";
import { institutionScope } from "@/lib/resources/scope";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ institutionSlug: string; agentId: string; skillId: string }> },
) {
  const { institutionSlug, agentId, skillId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
    const result = await service.downloadArchive({
      scope,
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
