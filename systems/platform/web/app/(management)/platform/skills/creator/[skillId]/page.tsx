import { notFound } from "next/navigation";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import { toStudioState } from "@/lib/skills/editor-state";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import type { SkillStudioState } from "@/lib/skills/types";
import { getSkillTarget } from "@/lib/skills/queries";
import type { PlatformManagementActorContext } from "@/lib/resources/management-context";
import {
  loadLatestSkillStudioAction,
  validateSkillStudioAction,
  publishSkillAction,
  saveCreatorSessionAction,
  validateCreatorSessionAction,
} from "../../actions";

const PLATFORM_CREATOR_SCOPE: CreatorRunRequest["scope"] = { kind: "platform" };

async function loadEditor(
  management: PlatformManagementActorContext,
  skillId: string,
): Promise<{ state: SkillStudioState; packageRevisionId: string | null; systemRole: "skill_creator_workflow" | null }> {
  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const target = await getSkillTarget({ management, skillId });
  const loaded = await service.load({
    scope: target.targetScope,
    agentId: GLOBAL_AGENT_ID,
    skillId,
  });
  return {
    state: toStudioState(loaded),
    packageRevisionId: loaded.packageRevisionId,
    systemRole: loaded.systemRole,
  };
}

export default async function EditPlatformSkillCreatorPage({
  params,
}: {
  params: Promise<{ skillId: string }>;
}) {
  const { skillId } = await params;
  const management = await requirePlatformManagementContext();
  if (process.env.SKILL_CREATOR_ENABLED !== "true") notFound();
  serverEnv();

  const loadStudio = loadEditor(management, skillId).catch(() => notFound());
  const result = await loadStudio;

  const { state, packageRevisionId, systemRole } = result;
  const creatorAvailability = await loadCreatorAvailability(
    systemRole === "skill_creator_workflow" ? packageRevisionId ?? undefined : undefined,
    "Workflow Creator tidak dapat dimuat saat ini.",
  );

  return (
    <SkillCreatorWorkspace
      initialStudioState={state}
      agentId={GLOBAL_AGENT_ID}
      creatorAvailability={creatorAvailability}
      scope={PLATFORM_CREATOR_SCOPE}
      baselineRevisionId={packageRevisionId}
      basePath="/platform/skills"
      onSaveCreator={saveCreatorSessionAction}
      onPublish={publishSkillAction}
      onReload={loadLatestSkillStudioAction.bind(null, skillId)}
      onValidate={validateSkillStudioAction}
      onValidateCreator={validateCreatorSessionAction}
      intent="edit"
    />
  );
}
