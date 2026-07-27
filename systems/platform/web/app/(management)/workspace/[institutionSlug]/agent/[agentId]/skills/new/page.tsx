import { notFound } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { institutionScope } from "@/lib/resources/scope";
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

export default async function NewSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string }>;
}) {
  const { institutionSlug, agentId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });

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

  const onSave = saveSkillStudioAction.bind(null, institutionSlug);
  const onReload = loadNewSkillStudioAction.bind(null, institutionSlug, agentId);
  const onGenerate = generateSkillStudioAction.bind(
    null,
    institutionSlug,
    "interview",
  );
  const onImproveDescription = generateSkillStudioAction.bind(
    null,
    institutionSlug,
    "improve_description",
  );

  return (
    <SkillStudio
      initialState={initialState}
      onSave={onSave}
      onReload={onReload}
      onInspect={inspectSkillUploadStudioAction.bind(null, institutionSlug)}
      onValidate={validateSkillStudioAction.bind(null, institutionSlug)}
      onAiGenerate={onGenerate}
      onAiImproveDescription={onImproveDescription}
      basePath={`/workspace/${institutionSlug}/agent/${agentId}`}
      initialMcpConnections={mcpConnections}
      onRefreshMcpReference={loadMcpReferenceAction.bind(null, institutionSlug)}
      mcpReferenceError={mcpError}
    />
  );
}
