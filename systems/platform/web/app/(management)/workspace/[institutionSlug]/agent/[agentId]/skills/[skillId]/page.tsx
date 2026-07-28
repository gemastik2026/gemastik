import { notFound } from "next/navigation";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { getPpidSkillPreviewKey } from "@/components/skill-studio/ppid-skill-conversation-preview";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import { institutionScope } from "@/lib/resources/scope";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import {
  saveSkillStudioAction,
  loadLatestSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  generateSkillStudioAction,
  loadMcpReferenceAction,
} from "../actions";

export default async function EditSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string; skillId: string }>;
}) {
  const { institutionSlug, agentId, skillId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  const loadStudio = service.load({
    scope,
    agentId,
    skillId,
  });

  const [loaded, mcpConnections, mcpError] = await Promise.all([
    loadStudio,
    queryMcpReference(scope, actor.id).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([studio, [connections, error]]) => [studio, connections, error] as const).catch(() => notFound());

  const state = {
    skillId: loaded.skillId,
    lockVersion: loaded.expectedLockVersion,
    publicationStatus: "unpublished" as const,
    archivedAt: null,
    files: loaded.files.map((f) => ({
      ...f,
      origin: { kind: "stored" as const, fileId: f.id, checksum: f.checksum },
    })),
    selectedPath: loaded.activePath,
    validation: loaded.validation,
    pendingProposal: null,
    acceptedOperationIds: [],
    rejectedOperationIds: [],
    dirty: false,
  };

  const onGenerate = generateSkillStudioAction.bind(
    null,
    institutionSlug,
    "interview",
  );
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
        onAiGenerate={onGenerate}
        basePath={`/workspace/${institutionSlug}/agent/${agentId}`}
        revisionId={loaded.packageRevisionId ?? undefined}
        initialMcpConnections={mcpConnections}
        onRefreshMcpReference={loadMcpReferenceAction.bind(null, institutionSlug)}
        mcpReferenceError={mcpError}
        evaluationContext={{ institutionSlug, agentId }}
        previewKey={previewKey}
      />
    </div>
  );
}
