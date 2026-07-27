import { requirePlatformAdmin } from "@/lib/auth/access";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillRevisionService } from "@/lib/skills/service";
import { platformScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ skillId: string; fileId: string }> },
) {
  const { skillId, fileId } = await params;
  await requirePlatformAdmin();

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  try {
    const scope = platformScope();
    const bytes = await service.readFile({
      scope,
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
