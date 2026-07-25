import { describe, expect, it } from "vitest";
import { resolveSandboxSelection, sandboxSelectionHref, type SandboxSelection } from "@/lib/sandbox/view-model";

const agents = [
  { id: "a2", name: "Beta", scenarios: [{ id: "s1" }] },
  { id: "a1", name: "Alpha", scenarios: [{ id: "s2" }, { id: "s3" }] },
  { id: "a3", name: "Gamma", scenarios: [{ id: "s5" }] },
];

describe("resolveSandboxSelection", () => {
  it("picks matching agent when agentId is provided", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1" });
    expect(result).toEqual({ agentId: "a1" });
  });

  it("falls back to first agent sorted by name when agentId is missing", () => {
    const result = resolveSandboxSelection(agents, {});
    expect(result.agentId).toBe("a1");
  });

  it("picks scenarioId when it belongs to the agent's scenarios", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1", scenarioId: "s3" });
    expect(result.scenarioId).toBe("s3");
  });

  it("omits scenarioId when it does not belong to agent's scenarios", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1", scenarioId: "nonexistent" });
    expect(result.scenarioId).toBeUndefined();
  });

  it("returns empty agentId when agents array is empty", () => {
    const result = resolveSandboxSelection([], { agentId: "nonexistent" });
    expect(result).toEqual({ agentId: "" });
  });
});

describe("sandboxSelectionHref", () => {
  it("generates href with agentId", () => {
    const sel: SandboxSelection = { agentId: "a1" };
    expect(sandboxSelectionHref("tenant-a", sel)).toBe("/workspace/tenant-a/sandbox?agentId=a1");
  });

  it("includes scenarioId when present", () => {
    const sel: SandboxSelection = { agentId: "a1", scenarioId: "s3" };
    expect(sandboxSelectionHref("tenant-a", sel)).toBe("/workspace/tenant-a/sandbox?agentId=a1&scenarioId=s3");
  });
});
