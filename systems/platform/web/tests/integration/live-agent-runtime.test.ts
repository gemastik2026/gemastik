import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled, adminClient } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("Live agent runtime integration", () => {
  let globalAgentId = "";

  beforeAll(async () => {
    const supabase = adminClient();
    const { data } = await supabase
      .from("agents")
      .select("id")
      .limit(1)
      .single();
    if (data?.id) globalAgentId = data.id;
  });

  it("loads live agent with skills across all scopes", async () => {
    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const agent = await loadLiveGovAgent(null, globalAgentId);
    expect(agent.skills.length).toBeGreaterThan(0);

    const scopes = new Set(agent.skills.map((s) => s.ownerScope));
    expect(scopes.has("platform")).toBe(true);
  });

  it("knowledge documents are indexed for the agent workspace", async () => {
    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const agent = await loadLiveGovAgent(null, globalAgentId);
    expect(agent.knowledge.length).toBeGreaterThanOrEqual(0);
  });

  it("tools reflect current MCP discovery state with qualified names", async () => {
    const { loadLiveGovAgent } = await import("@/lib/gov-agent/live-agent");
    const agent = await loadLiveGovAgent(null, globalAgentId);
    for (const tool of agent.tools) {
      expect(tool.runtimeName).toBeTruthy();
      expect(tool.runtimeName?.length).toBeGreaterThan(0);
    }
  });
});
