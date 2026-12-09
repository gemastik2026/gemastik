import { notFound } from "next/navigation";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { getPpidSkillPreviewKey } from "@/components/skill-studio/ppid-skill-conversation-preview";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import { toStudioState } from "@/lib/skills/editor-state";
import { queryMcpReference } from "@/lib/skills/mcp-reference";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import { getSkillTargetFromApi } from "@/lib/skills/api-client";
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

  const loadStudio = getSkillTargetFromApi(management, skillId).then((target) => {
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
      files: editor.files,
    };
  });

  const [loaded, mcpConnections, mcpError] = await Promise.all([
    loadStudio,
    queryMcpReference(management).then(
      (c): [McpReferenceConnection[], null] => [c, null],
      (e: unknown): [McpReferenceConnection[], string] => [
        [],
        e instanceof Error ? e.message : "Gagal memuat referensi MCP.",
      ],
    ),
  ])
    .then(([studio, [connections, error]]) => [studio, connections, error] as const)
    .catch(() => notFound());

  const state = loaded.state;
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
        onRefreshMcpReference={() => void loadMcpReferenceAction(institutionSlug)}
        mcpReferenceError={mcpError}
        previewKey={previewKey}
      />
    </div>
  );
}
