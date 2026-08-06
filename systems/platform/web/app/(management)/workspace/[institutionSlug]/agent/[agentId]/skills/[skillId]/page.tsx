import { notFound } from "next/navigation";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { getPpidSkillPreviewKey } from "@/components/skill-studio/ppid-skill-conversation-preview";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import { toStudioState } from "@/lib/skills/editor-state";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { getSkillTarget } from "@/lib/skills/queries";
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

export default async function EditSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string; skillId: string }>;
}) {
  const { institutionSlug, agentId, skillId } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);
  if (agentId !== GLOBAL_AGENT_ID) notFound();

  const creatorEnabled = process.env.SKILL_CREATOR_ENABLED === "true";
  const creatorScope: CreatorRunRequest["scope"] = { kind: "workspace", institutionSlug };

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const loadStudio = getSkillTarget({ management, skillId }).then((target) => service.load({
    scope: target.targetScope,
    agentId: GLOBAL_AGENT_ID,
    skillId,
  }));

  const [loaded, mcpConnections, mcpError] = await Promise.all([
    loadStudio,
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([studio, [connections, error]]) => [studio, connections, error] as const).catch(() => notFound());

  const state = toStudioState(loaded);
  const packageRevisionId = loaded.packageRevisionId;
  const basePath = `/workspace/${institutionSlug}/agent/${agentId}`;

  if (creatorEnabled) {
    serverEnv();
    const creatorAvailability = await loadCreatorAvailability(
      undefined,
      "Workflow Creator tidak dapat dimuat saat ini. Anda tetap dapat menyunting Skill secara manual.",
    );
    return (
      <SkillCreatorWorkspace
        initialStudioState={state}
        agentId={agentId}
        creatorAvailability={creatorAvailability}
        scope={creatorScope}
        baselineRevisionId={packageRevisionId}
        basePath={basePath}
        onSave={saveSkillStudioAction.bind(null, institutionSlug)}
        onSaveCreator={saveCreatorSessionAction.bind(null, institutionSlug)}
        onPublish={publishSkillAction.bind(null, institutionSlug, GLOBAL_AGENT_ID)}
        onReload={loadLatestSkillStudioAction.bind(null, institutionSlug, agentId, skillId)}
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

  const previewKey = (() => {
    const skillMarkdown = loaded.files.find((file) => file.path === "SKILL.md")?.text;
    if (!skillMarkdown) return null;
    try {
      return getPpidSkillPreviewKey(projectSkillMarkdown(skillMarkdown).name);
    } catch {
      return null;
    }
  })();
  return (
    <div className="flex flex-col gap-6">
      <SkillStudio
        initialState={state}
        onSave={saveSkillStudioAction.bind(null, institutionSlug)}
        onReload={loadLatestSkillStudioAction.bind(null, institutionSlug, agentId, skillId)}
        onInspect={inspectSkillUploadStudioAction.bind(null, institutionSlug)}
        onValidate={validateSkillStudioAction.bind(null, institutionSlug)}
        basePath={basePath}
        revisionId={packageRevisionId ?? undefined}
        initialMcpConnections={mcpConnections}
        onRefreshMcpReference={loadMcpReferenceAction.bind(null, institutionSlug)}
        mcpReferenceError={mcpError}
        previewKey={previewKey}
      />
    </div>
  );
}
