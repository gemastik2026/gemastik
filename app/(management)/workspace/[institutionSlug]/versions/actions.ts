"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { publishAgent, rollbackAgent } from "@/lib/publication/service";

function refresh(institutionSlug: string, agentId: string) {
  revalidatePath(`/workspace/${institutionSlug}/versions?agentId=${agentId}`);
  revalidatePath(`/workspace/${institutionSlug}/versions`);
  revalidatePath("/");
}

export async function publishAgentAction(institutionSlug: string, agentId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const targetAgentId = z.uuid().parse(agentId);
  const result = await publishAgent({ actorId: actor.id, institutionId: membership.institutionId, agentId: targetAgentId });
  refresh(institutionSlug, targetAgentId);
  return result;
}

export async function rollbackAgentAction(institutionSlug: string, agentId: string, versionId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const targetAgentId = z.uuid().parse(agentId);
  const result = await rollbackAgent({
    actorId: actor.id,
    institutionId: membership.institutionId,
    agentId: targetAgentId,
    versionId: z.uuid().parse(versionId),
  });
  refresh(institutionSlug, targetAgentId);
  return result;
}
