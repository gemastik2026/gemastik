import { describe, expect, it } from "vitest";
import { buildGovConversationAgent, type RunControl } from "@/lib/gov-agent/agent-factory";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import type { StreamEvent } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1", agentId: "a1", agentLockVersion: 1,
    name: "Agen PPID", description: "", instructions: "", fallbackMessage: "fallback",
    accessPolicies: [], documentPolicies: [],
    skills: [],
    knowledge: [],
    tools: [
      {
        id: "t1", ownerScope: "institution", connectionId: "conn-1",
        name: "Lookup", runtimeName: "ppid_lookup_status", description: "",
        inputSchema: {}, mutation: false, requiresConfirmation: false,
        accessPolicy: null, documentPolicies: [], available: true, unavailableReason: null,
      },
      {
        id: "t2", ownerScope: "institution", connectionId: "conn-1",
        name: "Submit", runtimeName: "ppid_submit_request", description: "",
        inputSchema: {}, mutation: true, requiresConfirmation: true,
        accessPolicy: null, documentPolicies: [], available: true, unavailableReason: null,
      },
    ],
    mcpEndpoints: [
      { connectionId: "conn-1", url: "http://ppid-mcp:3001/mcp", headers: { authorization: "Bearer x" } },
    ],
  };
}

function harness() {
  const events: StreamEvent[] = [];
  const control: RunControl = {
    handoffRequested: null,
    knowledgeAnswer: null,
    mutationOutcome: null,
  };
  const built = buildGovConversationAgent({
    live: live(),
    conversationId: "conv-1",
    gate: { current: initialGateState() },
    attachments: [],
    signal: new AbortController().signal,
    sink: { emit: (event) => events.push(event) },
    control,
    deps: {
      answerInformation: async ({ onToken, onCitation }) => {
        onToken("Jawaban ");
        onToken("resmi.");
        onCitation({ sourceId: crypto.randomUUID(), title: "UU 14/2008", location: {} });
        return { text: "Jawaban resmi.", citations: [] };
      },
      dispatch: async () => ({ outcome: "submitted", message: "ok" }),
      mcpServerFactory: (endpoint, allowedTools) => ({
        kind: "fake-mcp",
        endpoint,
        allowedTools,
        connect: async () => {},
        close: async () => {},
      }) as never,
    },
  });
  return { events, control, built };
}

describe("buildGovConversationAgent", () => {
  it("builds an agent with platform tools and one MCP client per endpoint", () => {
    const { built } = harness();
    expect(built.agent.name).toBe("gov-conversation-agent");
    const toolNames = built.agent.tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toContain("knowledge_search");
    expect(toolNames).toContain("request_handoff");
    expect(toolNames).toContain("submit_ppid_submit_request");
    expect(built.mcpServers).toHaveLength(1);
    const fake = built.mcpServers[0] as unknown as { endpoint: { url: string }; allowedTools: string[] };
    expect(fake.endpoint.url).toBe("http://ppid-mcp:3001/mcp");
    expect(fake.allowedTools).toEqual(["ppid_lookup_status"]);
  });

  it("knowledge_search streams tokens and citations through the sink and records the answer", async () => {
    const { built, events, control } = harness();
    const knowledgeTool = built.agent.tools.find((tool: { name: string }) => tool.name === "knowledge_search")!;
    const result = await knowledgeTool.execute({ query: "apa itu PPID?" } as never, undefined as never);
    expect(events.filter((event) => event.type === "token").map((event) => event.type === "token" && event.delta)).toEqual(["Jawaban ", "resmi."]);
    expect(events.some((event) => event.type === "citation")).toBe(true);
    expect(control.knowledgeAnswer?.text).toBe("Jawaban resmi.");
    expect(typeof result).toBe("string");
  });

  it("request_handoff records the handoff deterministically", async () => {
    const { built, control } = harness();
    const handoffTool = built.agent.tools.find((tool: { name: string }) => tool.name === "request_handoff")!;
    const result = await handoffTool.execute({ reason: "di luar kewenangan" } as never, undefined as never);
    expect(control.handoffRequested).toEqual({ reason: "di luar kewenangan" });
    expect(typeof result).toBe("string");
  });
});
