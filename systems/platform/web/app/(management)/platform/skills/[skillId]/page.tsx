import { notFound } from "next/navigation";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import { toStudioState } from "@/lib/skills/editor-state";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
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
  publishSkillAction,
  saveCreatorSessionAction,
  validateCreatorSessionAction,
} from "../actions";

const PLATFORM_CREATOR_SCOPE: CreatorRunRequest["scope"] = { kind: "platform" };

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

  const creatorEnabled = process.env.SKILL_CREATOR_ENABLED === "true";
  const loadStudio = loadEditor(management, skillId).catch(() => notFound());

  const [result, mcpConnections, mcpError] = await Promise.all([
    loadStudio,
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([studio, [connections, error]]) => [studio, connections, error] as const);

  const { state, packageRevisionId, systemRole } = result;

  if (creatorEnabled) {
    serverEnv();
    // Editing the system workflow itself is only reachable on this platform
    // route and must pin the exact revision loaded at page start so a save in
    // another tab never changes the workflow this session runs against.
    const creatorAvailability = await loadCreatorAvailability(
      systemRole === "skill_creator_workflow" ? packageRevisionId ?? undefined : undefined,
      "Workflow Creator tidak dapat dimuat saat ini. Anda tetap dapat menyunting Skill secara manual.",
    );
    return (
      <SkillCreatorWorkspace
        initialStudioState={state}
        agentId={GLOBAL_AGENT_ID}
        creatorAvailability={creatorAvailability}
        scope={PLATFORM_CREATOR_SCOPE}
        baselineRevisionId={packageRevisionId}
        basePath="/platform/skills"
        onSave={saveSkillStudioAction}
        onSaveCreator={saveCreatorSessionAction}
        onPublish={publishSkillAction}
        onReload={loadLatestSkillStudioAction.bind(null, skillId)}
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
