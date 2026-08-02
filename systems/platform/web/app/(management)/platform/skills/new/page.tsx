import { requirePlatformAdmin } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { platformScope } from "@/lib/resources/scope";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import {
  saveSkillStudioAction,
  loadNewSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  loadMcpReferenceAction,
  publishSkillAction,
  saveCreatorSessionAction,
  validateCreatorSessionAction,
} from "../actions";

const PLATFORM_CREATOR_SCOPE: CreatorRunRequest["scope"] = { kind: "platform" };

export default async function NewPlatformSkillPage() {
  const actor = await requirePlatformAdmin() as { id: string };

  const scope = platformScope();
  const creatorEnabled = process.env.SKILL_CREATOR_ENABLED === "true";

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

  if (creatorEnabled) {
    serverEnv();
    const creatorAvailability = await loadCreatorAvailability(
      undefined,
      "Workflow Creator tidak dapat dimuat saat ini. Anda tetap dapat membuat Skill secara manual.",
    );
    return (
      <SkillCreatorWorkspace
        initialStudioState={initialState}
        agentId={GLOBAL_AGENT_ID}
        creatorAvailability={creatorAvailability}
        scope={PLATFORM_CREATOR_SCOPE}
        baselineRevisionId={null}
        basePath="/platform/skills"
        onSave={saveSkillStudioAction}
        onSaveCreator={saveCreatorSessionAction}
        onPublish={publishSkillAction}
        onReload={loadNewSkillStudioAction}
        onInspect={inspectSkillUploadStudioAction}
        onValidate={validateSkillStudioAction}
        onValidateCreator={validateCreatorSessionAction}
        mcpReference={{
          initialConnections: mcpConnections,
          onRefresh: loadMcpReferenceAction,
          error: mcpError,
        }}
      />
    );
  }

  return (
    <SkillStudio
      initialState={initialState}
      onSave={saveSkillStudioAction}
      onReload={loadNewSkillStudioAction}
      onInspect={inspectSkillUploadStudioAction}
      onValidate={validateSkillStudioAction}
      basePath="/platform/skills"
      initialMcpConnections={mcpConnections}
      onRefreshMcpReference={loadMcpReferenceAction}
      mcpReferenceError={mcpError}
    />
  );
}
