import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { GLOBAL_AGENT_ID } from "./global-agent";
import {
  WorkspaceAgentInvariantError,
  type WorkspaceAgent,
} from "./workspace-agent-invariant";

export { WorkspaceAgentInvariantError, type WorkspaceAgent } from "./workspace-agent-invariant";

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
  _institutionId: string,
): Promise<WorkspaceAgent> {
  const { data, error } = await createAdminSupabase()
    .from("agents")
    .select("id,name")
    .eq("id", GLOBAL_AGENT_ID)
    .maybeSingle();
  if (error) throw new Error("Agent workspace tidak dapat dimuat.");
  if (!data) throw new WorkspaceAgentInvariantError("global", 0);
  return data;
}
