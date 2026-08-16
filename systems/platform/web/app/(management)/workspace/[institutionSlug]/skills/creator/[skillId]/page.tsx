import { notFound } from "next/navigation";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import { toStudioState } from "@/lib/skills/editor-state";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import { getSkillTarget } from "@/lib/skills/queries";
import {
  loadLatestSkillStudioAction,
  validateSkillStudioAction,
  publishSkillAction,
  saveCreatorSessionAction,
  validateCreatorSessionAction,
} from "../../studio-actions";

export default async function EditWorkspaceSkillCreatorPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; skillId: string }>;
}) {
  const { institutionSlug, skillId } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);
  if (process.env.SKILL_CREATOR_ENABLED !== "true") notFound();
  serverEnv();

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const loadStudio = getSkillTarget({ management, skillId }).then((target) => service.load({
    scope: target.targetScope,
    agentId: GLOBAL_AGENT_ID,
    skillId,
  }));
  const loaded = await loadStudio.catch(() => notFound());

  const creatorAvailability = await loadCreatorAvailability(undefined, "Workflow Creator tidak dapat dimuat saat ini.");
  const basePath = `/workspace/${institutionSlug}/skills`;
  const scope: CreatorRunRequest["scope"] = { kind: "workspace", institutionSlug };

  return (
    <SkillCreatorWorkspace
      initialStudioState={toStudioState(loaded)}
      agentId={GLOBAL_AGENT_ID}
      creatorAvailability={creatorAvailability}
      scope={scope}
      baselineRevisionId={loaded.packageRevisionId}
      basePath={basePath}
      onPublish={publishSkillAction.bind(null, institutionSlug)}
      onReload={loadLatestSkillStudioAction.bind(null, institutionSlug, skillId)}
      onValidate={validateSkillStudioAction.bind(null, institutionSlug)}
      onSaveCreator={saveCreatorSessionAction.bind(null, institutionSlug)}
      onValidateCreator={validateCreatorSessionAction.bind(null, institutionSlug)}
      intent="edit"
    />
  );
}
