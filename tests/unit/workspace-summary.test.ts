import { describe, expect, it } from "vitest";
import { areAllMcpConnectionsHealthy, areRequiredScenariosReady } from "@/lib/workspace/readiness";

const agent = { id: "agent-1", updatedAt: "2026-07-19T10:00:00.000Z" };
const scenario = (run: Partial<{ id: string; scenarioId: string; agentId: string; status: string; target: string; createdAt: string }> | null) => ({
  id: "scenario-1",
  agentId: "agent-1",
  required: true,
  lastRunId: "run-1",
  run: run && {
    id: run.id ?? "run-1",
    scenarioId: run.scenarioId ?? "scenario-1",
    agentId: run.agentId ?? "agent-1",
    status: run.status ?? "passed",
    target: run.target ?? "draft",
    createdAt: run.createdAt ?? "2026-07-19T10:00:01.000Z",
  },
});

describe("workspace readiness", () => {
  it("requires the referenced required-scenario run to be passed, draft, current, and correctly associated", () => {
    expect(areRequiredScenariosReady(agent, [scenario({})])).toBe(true);
    for (const invalid of [
      scenario({ status: "failed" }),
      scenario({ target: "published" }),
      scenario({ createdAt: "2026-07-19T09:59:59.000Z" }),
      scenario({ id: "other-run" }),
      scenario({ scenarioId: "other-scenario" }),
      scenario({ agentId: "other-agent" }),
      scenario(null),
    ]) expect(areRequiredScenariosReady(agent, [invalid])).toBe(false);
  });

  it("requires at least one MCP connection and every connection healthy", () => {
    expect(areAllMcpConnectionsHealthy([])).toBe(false);
    expect(areAllMcpConnectionsHealthy([{ status: "healthy" }, { status: "unhealthy" }])).toBe(false);
    expect(areAllMcpConnectionsHealthy([{ status: "healthy" }, { status: "healthy" }])).toBe(true);
  });
});
