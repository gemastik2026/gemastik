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
    super(`Workspace ${institutionId} must contain exactly one agent; found ${String(count)}.`);
    this.name = "WorkspaceAgentInvariantError";
  }
}
