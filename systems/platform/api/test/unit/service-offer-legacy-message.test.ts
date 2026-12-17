import { describe, expect, it } from "vitest";
import { isAutomatedLegacyMessage } from "../../src/conversations/agent/agent-runtime.service";

describe("legacy service-selection message provenance", () => {
  it("hides only messages with explicit automation metadata", () => {
    expect(isAutomatedLegacyMessage({ automated: true })).toBe(true);
    expect(isAutomatedLegacyMessage({ synthetic: true })).toBe(true);
    expect(isAutomatedLegacyMessage({ source: "service_selection" })).toBe(true);
    expect(isAutomatedLegacyMessage({ source: "service_selection_decision" })).toBe(true);
    expect(isAutomatedLegacyMessage({ source: "citizen" })).toBe(false);
    expect(isAutomatedLegacyMessage({})).toBe(false);
    expect(isAutomatedLegacyMessage(null)).toBe(false);
    expect(isAutomatedLegacyMessage("automated")).toBe(false);
  });
});
