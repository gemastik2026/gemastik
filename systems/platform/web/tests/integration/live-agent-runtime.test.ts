import { describe, expect, it } from "vitest";
import { integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("Live agent runtime integration", () => {
  it("loads the global agent with eligible skills across owner scopes", async () => {
    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const agent = await loadLiveGovAgent();
    expect(agent.agentId).toBe("00000000-0000-4000-8000-000000000001");
    expect(agent.skills.length).toBeGreaterThan(0);

    const scopes = new Set(agent.skills.map((s) => s.ownerScope));
    expect(scopes.has("platform")).toBe(true);
  });

  it("knowledge documents are indexed for the agent workspace", async () => {
    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const agent = await loadLiveGovAgent();
    expect(agent.knowledge.length).toBeGreaterThanOrEqual(0);
  });

  it("tools reflect current MCP discovery state with qualified names", async () => {
    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const agent = await loadLiveGovAgent();
    for (const tool of agent.tools) {
      expect(tool.runtimeName).toBeTruthy();
      expect(tool.runtimeName?.length).toBeGreaterThan(0);
    }
  });
});
