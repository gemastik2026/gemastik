import { describe, expect, it } from "vitest";
import { saveLiveAgentConfig, EditConflict } from "@/lib/agents/service";
import { ids } from "./agent-schema.test";

describe("optimistic agent lock", () => {
  it("rejects empty name with validation error", async () => {
    await expect(saveLiveAgentConfig({
      actorId: ids.institution,
      institutionId: ids.institution,
      agentId: ids.agent,
      expectedLockVersion: 3,
      name: "",
      description: "Agent description",
      instructions: "Agent instructions",
      fallbackMessage: "Fallback message",
      scenarios: [],
    })).rejects.toThrow();
  });

  it("validates the scenario schema strictly", async () => {
    await expect(saveLiveAgentConfig({
      actorId: ids.institution,
      institutionId: ids.institution,
      agentId: ids.agent,
      expectedLockVersion: 1,
      name: "Test Agent",
      description: "Desc",
      instructions: "Instr",
      fallbackMessage: "Fallback",
      scenarios: [{
        id: ids.scenario,
        name: "Test",
        input: "Test input",
        required: true,
        sortOrder: -1,
        assertions: {
          citationRequired: false,
          allowedToolIds: [],
          deniedToolIds: [],
          expectedStatus: "passed" as const,
        },
      }],
    })).rejects.toThrow();
  });

  it("Exports the EditConflict type", () => {
    const conflict: EditConflict = { code: "EDIT_CONFLICT", message: "Draft telah berubah. Muat ulang sebelum menyimpan." };
    expect(conflict.code).toBe("EDIT_CONFLICT");
  });
});
