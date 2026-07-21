import { describe, expect, it } from "vitest";
import { evaluateAssertions } from "@/lib/sandbox/assertions";

const skillId = "00000000-0000-4000-8000-000000000201";
const allowedToolId = "00000000-0000-4000-8000-000000000202";
const deniedToolId = "00000000-0000-4000-8000-000000000203";

describe("evaluateAssertions", () => {
  it("evaluates structure and never compares exact model prose", () => {
    const result = evaluateAssertions({
      assertions: {
        citationRequired: true,
        expectedSkillId: skillId,
        allowedToolIds: [allowedToolId],
        deniedToolIds: [deniedToolId],
        expectedStatus: "passed",
      },
      actual: {
        status: "completed",
        selectedSkillId: skillId,
        citations: [{ sourceId: "source", title: "SOP", location: { page: 1 } }],
        toolTrace: [{ toolId: allowedToolId, name: "validate", decision: "called", input: {}, output: { valid: true }, status: "success" }],
      },
    });

    expect(result.passed).toBe(true);
    expect(result.checks.map((check) => check.name)).toEqual([
      "citation_presence", "selected_skill", "allowed_tool_subset", "denied_tool_absence", "expected_status",
    ]);
  });

  it("reports each failed structural check with a useful message", () => {
    const result = evaluateAssertions({
      assertions: {
        citationRequired: true,
        expectedSkillId: skillId,
        allowedToolIds: [allowedToolId],
        deniedToolIds: [deniedToolId],
        expectedStatus: "passed",
      },
      actual: {
        status: "failed",
        selectedSkillId: "00000000-0000-4000-8000-000000000299",
        citations: [],
        toolTrace: [{ toolId: deniedToolId, name: "create", decision: "called", input: {}, output: {}, status: "success" }],
      },
    });

    expect(result.passed).toBe(false);
    expect(result.checks.every((check) => !check.passed)).toBe(true);
    expect(result.checks.every((check) => check.message.length > 0)).toBe(true);
  });
});
