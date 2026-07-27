import { requirePlatformAdmin } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { platformScope } from "@/lib/resources/scope";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import {
  saveSkillStudioAction,
  loadNewSkillStudioAction,
  generateSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  loadMcpReferenceAction,
} from "../actions";

export default async function NewPlatformSkillPage() {
  const actor = await requirePlatformAdmin() as { id: string };

  const scope = platformScope();

  const [initialState, mcpConnections, mcpError] = await Promise.all([
    Promise.resolve(createInitialSkillStudioState({
      agentId: GLOBAL_AGENT_ID,
      lockVersion: 1,
    })),
    queryMcpReference(scope, actor.id).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([state, [connections, error]]) => [state, connections, error] as const);

  const onGenerate = generateSkillStudioAction.bind(null, "interview");
  const onImproveDescription = generateSkillStudioAction.bind(null, "improve_description");

  return (
    <SkillStudio
      initialState={initialState}
      onSave={saveSkillStudioAction}
      onReload={loadNewSkillStudioAction}
      onInspect={inspectSkillUploadStudioAction}
      onValidate={validateSkillStudioAction}
      onAiGenerate={onGenerate}
      onAiImproveDescription={onImproveDescription}
      basePath="/platform/skills"
      initialMcpConnections={mcpConnections}
      onRefreshMcpReference={loadMcpReferenceAction}
      mcpReferenceError={mcpError}
    />
  );
}
