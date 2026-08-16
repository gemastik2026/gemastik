import { notFound } from "next/navigation";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import {
  saveSkillStudioAction,
  loadNewSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  loadMcpReferenceAction,
  publishSkillAction,
  saveCreatorSessionAction,
  validateCreatorSessionAction,
} from "../studio-actions";

export default async function NewSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);

  const creatorEnabled = process.env.SKILL_CREATOR_ENABLED === "true";
  const creatorScope: CreatorRunRequest["scope"] = { kind: "workspace", institutionSlug };

  const repository = createSupabaseSkillRepository();
  const agentContext = await repository.loadAgentContext({
    scope: management.scope,
    agentId: GLOBAL_AGENT_ID,
    skillId: null,
  });
  if (!agentContext) notFound();

  const [initialState, mcpConnections, mcpError] = await Promise.all([
    Promise.resolve(createInitialSkillStudioState({
      agentId: GLOBAL_AGENT_ID,
      // A new Skill has no row yet; commit_skill_revision expects lock 0.
      // The agent context above is only an existence/scope check.
      lockVersion: 0,
    })),
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([state, [connections, error]]) => [state, connections, error] as const);

  const basePath = `/workspace/${institutionSlug}/skills`;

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
        scope={creatorScope}
        baselineRevisionId={null}
        basePath={basePath}
        onSave={saveSkillStudioAction.bind(null, institutionSlug)}
        onSaveCreator={saveCreatorSessionAction.bind(null, institutionSlug)}
        onPublish={publishSkillAction.bind(null, institutionSlug)}
        onReload={loadNewSkillStudioAction.bind(null, institutionSlug)}
        onInspect={inspectSkillUploadStudioAction.bind(null, institutionSlug)}
        onValidate={validateSkillStudioAction.bind(null, institutionSlug)}
        onValidateCreator={validateCreatorSessionAction.bind(null, institutionSlug)}
        mcpReference={{
          initialConnections: mcpConnections,
          onRefresh: loadMcpReferenceAction.bind(null, institutionSlug),
          error: mcpError,
        }}
      />
    );
  }

  const onSave = saveSkillStudioAction.bind(null, institutionSlug);
  const onReload = loadNewSkillStudioAction.bind(null, institutionSlug);
  return (
    <SkillStudio
      initialState={initialState}
      onSave={onSave}
      onReload={onReload}
      onInspect={inspectSkillUploadStudioAction.bind(null, institutionSlug)}
      onValidate={validateSkillStudioAction.bind(null, institutionSlug)}
      basePath={basePath}
      initialMcpConnections={mcpConnections}
      onRefreshMcpReference={loadMcpReferenceAction.bind(null, institutionSlug)}
      mcpReferenceError={mcpError}
    />
  );
}
