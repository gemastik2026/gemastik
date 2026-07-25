import { notFound } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import {
  saveSkillStudioAction,
  loadNewSkillStudioAction,
  generateSkillStudioAction,
  inspectSkillUploadStudioAction,
  validateSkillStudioAction,
} from "../actions";

export default async function NewSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string }>;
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

  const initialState = createInitialSkillStudioState({
    agentId,
    lockVersion: agentContext.lockVersion,
  });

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
    />
  );
}
