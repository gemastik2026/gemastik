import { notFound } from "next/navigation";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { toStudioState } from "@/lib/skills/editor-state";
import type { SkillStudioState } from "@/lib/skills/types";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { getSkillTarget } from "@/lib/skills/queries";
import type { PlatformManagementActorContext } from "@/lib/resources/management-context";
import {
  saveSkillStudioAction,
  loadLatestSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  loadMcpReferenceAction,
} from "../actions";

async function loadEditor(
  management: PlatformManagementActorContext,
  skillId: string,
): Promise<{ state: SkillStudioState; packageRevisionId: string | null; systemRole: "skill_creator_workflow" | null }> {
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const target = await getSkillTarget({ management, skillId });
  const loaded = await service.load({
    scope: target.targetScope,
    agentId: GLOBAL_AGENT_ID,
    skillId,
  });
  return {
    state: toStudioState(loaded),
    packageRevisionId: loaded.packageRevisionId,
    systemRole: loaded.systemRole,
  };
}

export default async function EditPlatformSkillPage({
  params,
}: {
  params: Promise<{ skillId: string }>;
}) {
  const { skillId } = await params;
  const management = await requirePlatformManagementContext();

  const loadStudio = loadEditor(management, skillId).catch(() => notFound());

  const [result, mcpConnections, mcpError] = await Promise.all([
    loadStudio,
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([studio, [connections, error]]) => [studio, connections, error] as const);

  const { state, packageRevisionId } = result;

  return (
    <div className="flex flex-col gap-6">
      <SkillStudio
        initialState={state}
        onSave={saveSkillStudioAction}
        onReload={loadLatestSkillStudioAction.bind(null, skillId)}
        onInspect={inspectSkillUploadStudioAction}
        onValidate={validateSkillStudioAction}
        basePath="/platform/skills"
        revisionId={packageRevisionId ?? undefined}
        initialMcpConnections={mcpConnections}
        onRefreshMcpReference={loadMcpReferenceAction}
        mcpReferenceError={mcpError}
      />
    </div>
  );
}
