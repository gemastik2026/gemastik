import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { getSkillTarget } from "@/lib/skills/queries";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ institutionSlug: string; agentId: string; skillId: string }> },
) {
  const { institutionSlug, agentId, skillId } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    if (agentId !== GLOBAL_AGENT_ID) throw new Error("RESOURCE_NOT_FOUND");
    const target = await getSkillTarget({ management, skillId });
    const result = await service.downloadArchive({
      scope: target.targetScope,
      agentId: GLOBAL_AGENT_ID,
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
