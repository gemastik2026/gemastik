import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { saveSkillAction, loadLatestSkillAction, inspectSkillUploadAction } from "../actions";

export default async function EditSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string; skillId: string }>;
}) {
  const { institutionSlug, agentId, skillId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);

  let state;
  try {
    state = await service.load({
      institutionId: membership.institutionId,
      agentId,
      skillId,
    });
  } catch {
    notFound();
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Edit Skill"
        description="Ubah file skill dan simpan revisi baru."
      />
      <SkillStudio
        initialState={state}
        onSave={saveSkillAction.bind(null, institutionSlug)}
        onReload={loadLatestSkillAction.bind(null, institutionSlug, agentId, skillId)}
        onInspect={inspectSkillUploadAction.bind(null, institutionSlug)}
        basePath={`/workspace/${institutionSlug}/agent/${agentId}`}
        revisionId={state.packageRevisionId ?? undefined}
      />
    </div>
  );
}
