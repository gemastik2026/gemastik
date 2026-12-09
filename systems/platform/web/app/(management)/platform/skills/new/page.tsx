import { requirePlatformManagementContext } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import * as skillQueries from "@/lib/skills/queries";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";
import {
  saveSkillStudioAction,
  loadNewSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  loadMcpReferenceAction,
} from "../actions";

export default async function NewPlatformSkillPage() {
  const management = await requirePlatformManagementContext();

  const [initialState, mcpConnections, mcpError, ownerOptions] = await Promise.all([
    Promise.resolve(
      createInitialSkillStudioState({
        agentId: GLOBAL_AGENT_ID,
        lockVersion: 1,
      }),
    ),
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e: unknown): [McpReferenceConnection[], string] => [
        [],
        e instanceof Error ? e.message : "Gagal memuat referensi MCP.",
      ],
    ),
    typeof skillQueries.getSkillOwnerFilterOptions === "function"
      ? skillQueries.getSkillOwnerFilterOptions(management)
      : Promise.resolve([]),
  ]).then(([state, [connections, error], owners]) => [state, connections, error, owners] as const);
  const platformOwnerOptions: PlatformOwnerOption[] = [
    { value: "platform", label: "Platform" },
    ...ownerOptions.flatMap((owner) =>
      owner.institutionStatus === "active" && owner.institutionId !== null
        ? [
            {
              value: owner.institutionId,
              label: `${String(owner.institutionName ?? owner.institutionSlug)} · Aktif`,
            },
          ]
        : [],
    ),
  ];

  return (
    <SkillStudio
      initialState={initialState}
      onSave={saveSkillStudioAction}
      onReload={loadNewSkillStudioAction}
      onInspect={inspectSkillUploadStudioAction}
      onValidate={validateSkillStudioAction}
      basePath="/platform/skills"
      initialMcpConnections={mcpConnections}
      onRefreshMcpReference={() => void loadMcpReferenceAction()}
      mcpReferenceError={mcpError}
      ownerOptions={platformOwnerOptions}
    />
  );
}
