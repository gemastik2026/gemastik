import { describe, expect, it } from "vitest";
import { resolveSandboxSelection, sandboxSelectionHref, type SandboxSelection } from "@/lib/sandbox/view-model";

const agents = [
  { id: "a2", name: "Beta", activeVersionId: null, scenarios: [{ id: "s1" }], activeVersionScenarios: [] },
  { id: "a1", name: "Alpha", activeVersionId: "v1", scenarios: [{ id: "s2" }, { id: "s3" }], activeVersionScenarios: [{ id: "s4" }] },
  { id: "a3", name: "Gamma", activeVersionId: "v2", scenarios: [{ id: "s5" }], activeVersionScenarios: [{ id: "s6" }] },
];

describe("resolveSandboxSelection", () => {
  it("picks matching agent when agentId is provided", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1" });
    expect(result).toEqual({ agentId: "a1", target: "draft" });
  });

  it("falls back to first agent sorted by name when agentId is missing", () => {
    const result = resolveSandboxSelection(agents, {});
    expect(result.agentId).toBe("a1");
    expect(result.target).toBe("draft");
  });

  it("falls back to draft when target is active_version but agent has no activeVersionId", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a2", target: "active_version" });
    expect(result.target).toBe("draft");
  });

  it("uses active_version when target is active_version and agent has activeVersionId", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1", target: "active_version" });
    expect(result.target).toBe("active_version");
  });

  it("picks scenarioId when it belongs to the current target's scenarios", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1", scenarioId: "s3" });
    expect(result.scenarioId).toBe("s3");
  });

  it("omits scenarioId when it does not belong to current target's scenarios", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1", scenarioId: "nonexistent" });
    expect(result.scenarioId).toBeUndefined();
  });

  it("picks scenarioId from activeVersionScenarios when target is active_version", () => {
    const result = resolveSandboxSelection(agents, { agentId: "a1", target: "active_version", scenarioId: "s4" });
    expect(result.scenarioId).toBe("s4");
  });

  it("returns empty agentId when agents array is empty", () => {
    const result = resolveSandboxSelection([], { agentId: "nonexistent" });
    expect(result).toEqual({ agentId: "", target: "draft" });
  });
});

describe("sandboxSelectionHref", () => {
  it("generates href with agentId and target", () => {
    const sel: SandboxSelection = { agentId: "a1", target: "draft" };
    expect(sandboxSelectionHref("tenant-a", sel)).toBe("/workspace/tenant-a/sandbox?agentId=a1&target=draft");
  });

  it("includes scenarioId when present", () => {
    const sel: SandboxSelection = { agentId: "a1", target: "draft", scenarioId: "s3" };
    expect(sandboxSelectionHref("tenant-a", sel)).toBe("/workspace/tenant-a/sandbox?agentId=a1&target=draft&scenarioId=s3");
  });
});
