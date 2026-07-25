import { notFound } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createNewSkillEditorState, parseSkillCreationSource } from "@/lib/skills/editor-state";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import {
  saveSkillAction,
  loadNewSkillAction,
  generateSkillStudioAction,
  inspectSkillUploadAction,
} from "../actions";

export default async function NewSkillPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string; agentId: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const { institutionSlug, agentId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const agentContext = await repository.loadAgentContext({
    institutionId: membership.institutionId,
    agentId,
    skillId: null,
  });
  if (!agentContext) notFound();

  const { mode } = await searchParams;
  const source = parseSkillCreationSource(mode);
  const initialState = createNewSkillEditorState({
    agentId,
    lockVersion: agentContext.lockVersion,
    source,
  });

  const onSave = saveSkillAction.bind(null, institutionSlug);
  const onReload = loadNewSkillAction.bind(null, institutionSlug, agentId, source);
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
      onInspect={inspectSkillUploadAction.bind(null, institutionSlug)}
      onAiGenerate={source === "ai" ? onGenerate : undefined}
      onAiImproveDescription={source === "ai" ? onImproveDescription : undefined}
      basePath={`/workspace/${institutionSlug}/agent/${agentId}`}
    />
  );
}
