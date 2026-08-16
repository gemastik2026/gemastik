import { notFound } from "next/navigation";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import {
  loadNewSkillStudioAction,
  validateSkillStudioAction,
  publishSkillAction,
  saveCreatorSessionAction,
  validateCreatorSessionAction,
} from "../../studio-actions";

export default async function NewWorkspaceSkillCreatorPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);
  if (process.env.SKILL_CREATOR_ENABLED !== "true") notFound();
  serverEnv();

  const repository = createSupabaseSkillRepository();
  const agentContext = await repository.loadAgentContext({
    scope: management.scope,
    agentId: GLOBAL_AGENT_ID,
    skillId: null,
  });
  if (!agentContext) notFound();

  const initialState = await Promise.resolve(createInitialSkillStudioState({ agentId: GLOBAL_AGENT_ID, lockVersion: 0 }));
  const creatorAvailability = await loadCreatorAvailability(undefined, "Workflow Creator tidak dapat dimuat saat ini.");
  const basePath = `/workspace/${institutionSlug}/skills`;
  const scope: CreatorRunRequest["scope"] = { kind: "workspace", institutionSlug };

  return (
    <SkillCreatorWorkspace
      initialStudioState={initialState}
      agentId={GLOBAL_AGENT_ID}
      creatorAvailability={creatorAvailability}
      scope={scope}
      baselineRevisionId={null}
      basePath={basePath}
      onPublish={publishSkillAction.bind(null, institutionSlug)}
      onReload={loadNewSkillStudioAction.bind(null, institutionSlug)}
      onValidate={validateSkillStudioAction.bind(null, institutionSlug)}
      onSaveCreator={saveCreatorSessionAction.bind(null, institutionSlug)}
      onValidateCreator={validateCreatorSessionAction.bind(null, institutionSlug)}
      intent="create"
    />
  );
}
