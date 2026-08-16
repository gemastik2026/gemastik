import { notFound } from "next/navigation";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { createInitialSkillStudioState } from "@/lib/skills/editor-state.server";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { SkillCreatorWorkspace } from "@/components/skill-creator/skill-creator-workspace";
import { serverEnv } from "@/lib/env";
import { loadCreatorAvailability } from "@/lib/skill-creator/workflow";
import * as skillQueries from "@/lib/skills/queries";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";
import type { CreatorRunRequest } from "@/lib/skill-creator/contracts";
import {
  loadNewSkillStudioAction,
  validateSkillStudioAction,
  publishSkillAction,
  saveCreatorSessionAction,
  validateCreatorSessionAction,
} from "../../actions";

const PLATFORM_CREATOR_SCOPE: CreatorRunRequest["scope"] = { kind: "platform" };

export default async function NewPlatformSkillCreatorPage() {
  const management = await requirePlatformManagementContext();
  if (process.env.SKILL_CREATOR_ENABLED !== "true") notFound();
  serverEnv();

  const [initialState, ownerOptions] = await Promise.all([
    Promise.resolve(createInitialSkillStudioState({
      agentId: GLOBAL_AGENT_ID,
      lockVersion: 0,
    })),
    typeof skillQueries.getSkillOwnerFilterOptions === "function"
      ? skillQueries.getSkillOwnerFilterOptions(management)
      : Promise.resolve([]),
  ]).then(([state, owners]) => [state, owners] as const);
  const platformOwnerOptions: PlatformOwnerOption[] = [
    { value: "platform", label: "Platform" },
    ...ownerOptions
      .filter((owner) => owner.institutionStatus === "active")
      .map((owner) => ({ value: owner.institutionId!, label: `${owner.institutionName ?? owner.institutionSlug} · Aktif` })),
  ];
  const creatorAvailability = await loadCreatorAvailability(
    undefined,
    "Workflow Creator tidak dapat dimuat saat ini.",
  );

  return (
    <SkillCreatorWorkspace
      initialStudioState={initialState}
      agentId={GLOBAL_AGENT_ID}
      creatorAvailability={creatorAvailability}
      scope={PLATFORM_CREATOR_SCOPE}
      baselineRevisionId={null}
      basePath="/platform/skills"
      onSaveCreator={saveCreatorSessionAction}
      onPublish={publishSkillAction}
      onReload={loadNewSkillStudioAction}
      onValidate={validateSkillStudioAction}
      onValidateCreator={validateCreatorSessionAction}
      ownerOptions={platformOwnerOptions}
      intent="create"
    />
  );
}
