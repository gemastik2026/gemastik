import { notFound } from "next/navigation";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { toStudioState } from "@/lib/skills/editor-state";
import type { SkillStudioState } from "@/lib/skills/types";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { getSkillTargetFromApi } from "@/lib/skills/api-client";
import type { PlatformManagementActorContext } from "@/lib/resources/management-context";
import {
  saveSkillStudioAction,
  loadLatestSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
  loadMcpReferenceAction,
} from "../actions";

async function loadEditor(
  management: PlatformManagementActorContext,
  skillId: string,
): Promise<{ state: SkillStudioState; packageRevisionId: string | null }> {
  const target = await getSkillTargetFromApi(management, skillId);
  const editor = target.detail.editor;
  return {
    state: toStudioState({
      skillId: editor.skillId,
      expectedLockVersion: editor.expectedLockVersion,
      publicationStatus: target.skill.publicationStatus,
      archivedAt: target.skill.archivedAt,
      files: editor.files,
      activePath: editor.activePath,
      validation: editor.validation,
    }),
    packageRevisionId: editor.packageRevisionId,
  };
}

export default async function EditPlatformSkillPage({
  params,
}: {
  params: Promise<{ skillId: string }>;
}) {
  const { skillId } = await params;
  const management = await requirePlatformManagementContext();

  const loadStudio = loadEditor(management, skillId).catch(() => notFound());

  const [result, mcpConnections, mcpError] = await Promise.all([
    loadStudio,
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e: unknown): [McpReferenceConnection[], string] => [
        [],
        e instanceof Error ? e.message : "Gagal memuat referensi MCP.",
      ],
    ),
  ]).then(([studio, [connections, error]]) => [studio, connections, error] as const);

  const { state, packageRevisionId } = result;

  return (
    <div className="flex flex-col gap-6">
      <SkillStudio
        initialState={state}
        onSave={saveSkillStudioAction}
        onReload={loadLatestSkillStudioAction.bind(null, skillId)}
        onInspect={inspectSkillUploadStudioAction}
        onValidate={validateSkillStudioAction}
        basePath="/platform/skills"
        revisionId={packageRevisionId ?? undefined}
        initialMcpConnections={mcpConnections}
        onRefreshMcpReference={() => void loadMcpReferenceAction()}
        mcpReferenceError={mcpError}
      />
    </div>
  );
}
