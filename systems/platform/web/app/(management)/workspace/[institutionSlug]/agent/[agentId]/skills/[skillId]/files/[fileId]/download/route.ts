import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { getSkillTarget } from "@/lib/skills/queries";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ institutionSlug: string; agentId: string; skillId: string; fileId: string }> },
) {
  const { institutionSlug, agentId, skillId, fileId } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    if (agentId !== GLOBAL_AGENT_ID) throw new Error("RESOURCE_NOT_FOUND");
    const target = await getSkillTarget({ management, skillId });
    const bytes = await service.readFile({
      scope: target.targetScope,
      agentId: GLOBAL_AGENT_ID,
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
