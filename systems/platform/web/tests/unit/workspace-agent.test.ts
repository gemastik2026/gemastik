import { describe, expect, it } from "vitest";
import {
  WorkspaceAgentInvariantError,
  requireSingleWorkspaceAgent,
  type WorkspaceAgent,
} from "@/lib/agents/workspace-agent";

const institutionId = "00000000-0000-4000-8000-000000000101";
const agent: WorkspaceAgent = {
  id: "00000000-0000-4000-8000-000000000102",
  name: "Dinas Informasi",
};

describe("workspace agent invariant", () => {
  it("returns the only workspace agent", () => {
    expect(requireSingleWorkspaceAgent(institutionId, [agent])).toEqual(agent);
  });

  it.each([
    { agents: [] as WorkspaceAgent[], count: 0 },
    { agents: [agent, { ...agent, id: "00000000-0000-4000-8000-000000000103" }], count: 2 },
  ])("rejects an invariant count of $count", ({ agents, count }) => {
    expect(() => requireSingleWorkspaceAgent(institutionId, agents)).toThrow(
      WorkspaceAgentInvariantError,
    );
    try {
      requireSingleWorkspaceAgent(institutionId, agents);
    } catch (error) {
      expect(error).toMatchObject({
        code: "WORKSPACE_AGENT_INVARIANT",
        institutionId,
        count,
      });
    }
  });
});
