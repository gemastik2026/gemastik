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

describe("WorkspaceAgentPage routing", () => {
  it("returns the only agent and enables a server redirect", () => {
    const result = requireSingleWorkspaceAgent(institutionId, [agent]);
    expect(result).toEqual(agent);
  });

  it("throws WorkspaceAgentInvariantError when no agents exist", () => {
    expect(() => requireSingleWorkspaceAgent(institutionId, []))
      .toThrow(WorkspaceAgentInvariantError);
  });

  it("throws WorkspaceAgentInvariantError when multiple agents exist", () => {
    const agents = [agent, { ...agent, id: "00000000-0000-4000-8000-000000000103" }];
    expect(() => requireSingleWorkspaceAgent(institutionId, agents))
      .toThrow(WorkspaceAgentInvariantError);
  });

  it("includes institutionId and count in error metadata", () => {
    try {
      requireSingleWorkspaceAgent(institutionId, []);
    } catch (error) {
      expect(error).toMatchObject({
        code: "WORKSPACE_AGENT_INVARIANT",
        institutionId,
        count: 0,
      });
    }
  });
});

describe("WorkspaceAgentErrorBoundary", () => {
  it("renders explanation and Coba lagi button for WorkspaceAgentInvariantError", async () => {
    const { render, screen } = await import("@testing-library/react");
    const { default: WorkspaceAgentError } = await import(
      "@/app/(management)/workspace/[institutionSlug]/agent/error"
    );
    const reset = () => {};
    const error = new WorkspaceAgentInvariantError(institutionId, 0);
    const { container } = render(<WorkspaceAgentError error={error} reset={reset} />);
    expect(container.textContent).toContain("Invariant agent workspace bermasalah");
    expect(screen.getByRole("button", { name: "Coba lagi" })).toBeInTheDocument();
  });

  it("forwards non-invariant errors with retry option", async () => {
    const { render, screen } = await import("@testing-library/react");
    const { default: WorkspaceAgentError } = await import(
      "@/app/(management)/workspace/[institutionSlug]/agent/error"
    );
    const reset = () => {};
    const error = new Error("Something else");
    const { container } = render(<WorkspaceAgentError error={error} reset={reset} />);
    expect(container.textContent).toContain("Coba lagi");
  });
});
