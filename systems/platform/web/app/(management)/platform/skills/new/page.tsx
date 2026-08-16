import { requirePlatformManagementContext } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import * as skillQueries from "@/lib/skills/queries";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";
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
  const management = await requirePlatformManagementContext();
  const creatorEnabled = process.env.SKILL_CREATOR_ENABLED === "true";

  const [initialState, mcpConnections, mcpError, ownerOptions] = await Promise.all([
    Promise.resolve(createInitialSkillStudioState({
      agentId: GLOBAL_AGENT_ID,
      lockVersion: 1,
    })),
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
    typeof skillQueries.getSkillOwnerFilterOptions === "function"
      ? skillQueries.getSkillOwnerFilterOptions(management)
      : Promise.resolve([]),
  ]).then(([state, [connections, error], owners]) => [state, connections, error, owners] as const);
  const platformOwnerOptions: PlatformOwnerOption[] = [
    { value: "platform", label: "Platform" },
    ...ownerOptions
      .filter((owner) => owner.institutionStatus === "active")
      .map((owner) => ({ value: owner.institutionId!, label: `${owner.institutionName ?? owner.institutionSlug} · Aktif` })),
  ];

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
        ownerOptions={platformOwnerOptions}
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
      ownerOptions={platformOwnerOptions}
    />
  );
}
