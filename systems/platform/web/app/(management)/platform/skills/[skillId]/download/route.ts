import { requirePlatformAdmin } from "@/lib/auth/access";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";
import { platformScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const { skillId } = await params;
  await requirePlatformAdmin();

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    const scope = platformScope();
    const result = await service.downloadArchive({
      scope,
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
