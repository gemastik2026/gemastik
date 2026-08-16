import { notFound } from "next/navigation";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { getPpidSkillPreviewKey } from "@/components/skill-studio/ppid-skill-conversation-preview";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { toStudioState } from "@/lib/skills/editor-state";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { getSkillTarget } from "@/lib/skills/queries";
import {
  saveSkillStudioAction,
  loadLatestSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  loadMcpReferenceAction,
} from "../studio-actions";

export default async function EditSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; skillId: string }>;
}) {
  const { institutionSlug, skillId } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);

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
  const basePath = `/workspace/${institutionSlug}/skills`;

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
        onReload={loadLatestSkillStudioAction.bind(null, institutionSlug, skillId)}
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
