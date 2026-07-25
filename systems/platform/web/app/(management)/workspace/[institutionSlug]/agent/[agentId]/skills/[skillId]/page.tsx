import { notFound } from "next/navigation";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import {
  saveSkillStudioAction,
  loadLatestSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  generateSkillStudioAction,
  loadMcpReferenceAction,
} from "../../actions";

export default async function EditSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string; skillId: string }>;
}) {
  const { institutionSlug, agentId, skillId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  let state: Parameters<typeof SkillStudio>[0]["initialState"];
  let loaded: Awaited<ReturnType<typeof service.load>>;
  let mcpConnections: McpReferenceConnection[] = [];
  let mcpError: string | null = null;

  try {
    const [studioResult, mcpResult] = await Promise.all([
      service.load({
        institutionId: membership.institutionId,
        agentId,
        skillId,
      }),
      queryMcpReference(membership.institutionId, actor.id).catch((e) => {
        mcpError = e instanceof Error ? e.message : "Gagal memuat referensi MCP.";
        return [] as McpReferenceConnection[];
      }),
    ]);
    loaded = studioResult;
    mcpConnections = mcpResult;
    state = {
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
  } catch {
    notFound();
  }

  const onGenerate = generateSkillStudioAction.bind(
    null,
    institutionSlug,
    "interview",
  );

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
      />
    </div>
  );
}
