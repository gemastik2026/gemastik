import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type WorkspaceAgent = {
  id: string;
  name: string;
};

export class WorkspaceAgentInvariantError extends Error {
  readonly code = "WORKSPACE_AGENT_INVARIANT" as const;

  constructor(
    readonly institutionId: string,
    readonly count: number,
  ) {
    super(`Workspace ${institutionId} must contain exactly one agent; found ${count}.`);
    this.name = "WorkspaceAgentInvariantError";
  }
}

export function requireSingleWorkspaceAgent(
  institutionId: string,
  agents: readonly WorkspaceAgent[],
): WorkspaceAgent {
  if (agents.length !== 1) {
    throw new WorkspaceAgentInvariantError(institutionId, agents.length);
  }
  return agents[0];
}

export async function getWorkspaceAgent(
  institutionId: string,
): Promise<WorkspaceAgent> {
  const parsedInstitutionId = z.uuid().parse(institutionId);
  const { data, error } = await createAdminSupabase()
    .from("agents")
    .select("id,name")
    .eq("institution_id", parsedInstitutionId)
    .limit(2);
  if (error) throw new Error("Agent workspace tidak dapat dimuat.");
  return requireSingleWorkspaceAgent(parsedInstitutionId, data);
}
