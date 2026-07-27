import { notFound } from "next/navigation";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { platformScope } from "@/lib/resources/scope";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { SkillStudioState } from "@/lib/skills/types";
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

async function loadEditor(skillId: string): Promise<{ state: SkillStudioState; packageRevisionId: string | null }> {
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const loaded = await service.load({
    scope: platformScope(),
    agentId: GLOBAL_AGENT_ID,
    skillId,
  });
  return {
    state: {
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
    },
    packageRevisionId: loaded.packageRevisionId,
  };
}

export default async function EditPlatformSkillPage({
  params,
}: {
  params: Promise<{ skillId: string }>;
}) {
  const { skillId } = await params;
  const actor = await requirePlatformAdmin() as { id: string };

  const scope = platformScope();
  const loadStudio = loadEditor(skillId).catch(() => notFound());

  const [result, mcpConnections, mcpError] = await Promise.all([
    loadStudio,
    queryMcpReference(scope, actor.id).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e): [McpReferenceConnection[], string] => [[], e instanceof Error ? e.message : "Gagal memuat referensi MCP."],
    ),
  ]).then(([studio, [connections, error]]) => [studio, connections, error] as const);

  const { state, packageRevisionId } = result;
  const onGenerate = generateSkillStudioAction.bind(null, "interview");

  return (
    <div className="flex flex-col gap-6">
      <SkillStudio
        initialState={state}
        onSave={saveSkillStudioAction}
        onReload={loadLatestSkillStudioAction.bind(null, skillId)}
        onInspect={inspectSkillUploadStudioAction}
        onValidate={validateSkillStudioAction}
        onAiGenerate={onGenerate}
        basePath="/platform/skills"
        revisionId={packageRevisionId ?? undefined}
        initialMcpConnections={mcpConnections}
        onRefreshMcpReference={loadMcpReferenceAction}
        mcpReferenceError={mcpError}
      />
    </div>
  );
}
