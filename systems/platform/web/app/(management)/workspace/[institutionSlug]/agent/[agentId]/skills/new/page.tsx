import { notFound } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { institutionScope } from "@/lib/resources/scope";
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
} from "../actions";

export default async function NewSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string }>;
}) {
  const { institutionSlug, agentId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const creatorEnabled = process.env.SKILL_CREATOR_ENABLED === "true";
  const creatorScope: CreatorRunRequest["scope"] = { kind: "workspace", institutionSlug };

  const repository = createSupabaseSkillRepository();
  const agentContext = await repository.loadAgentContext({
    scope,
    agentId,
    skillId: null,
  });
  if (!agentContext) notFound();

  const [initialState, mcpConnections, mcpError] = await Promise.all([
    Promise.resolve(createInitialSkillStudioState({
      agentId,
      lockVersion: agentContext.lockVersion,
    })),
    queryMcpReference(scope, actor.id).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([state, [connections, error]]) => [state, connections, error] as const);

  const basePath = `/workspace/${institutionSlug}/agent/${agentId}`;

  if (creatorEnabled) {
    serverEnv();
    const creatorAvailability = await loadCreatorAvailability(
      undefined,
      "Workflow Creator tidak dapat dimuat saat ini. Anda tetap dapat membuat Skill secara manual.",
    );
    return (
      <SkillCreatorWorkspace
        initialStudioState={initialState}
        agentId={agentId}
        creatorAvailability={creatorAvailability}
        scope={creatorScope}
        baselineRevisionId={null}
        basePath={basePath}
        onSave={saveSkillStudioAction.bind(null, institutionSlug)}
        onSaveCreator={saveCreatorSessionAction.bind(null, institutionSlug)}
        onPublish={publishSkillAction.bind(null, institutionSlug, GLOBAL_AGENT_ID)}
        onReload={loadNewSkillStudioAction.bind(null, institutionSlug, agentId)}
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
  const onReload = loadNewSkillStudioAction.bind(null, institutionSlug, agentId);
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
