import { describe, expect, it } from "vitest";
import { authorizeToolCall, validateToolArguments, validateToolSchema } from "@/lib/mcp/policy";

describe("MCP tool authorization", () => {
  it("fails unoffered tools before all other authorization state", () => {
    expect(() => {
      authorizeToolCall({
        offered: false,
        active: true,
        schemaValid: true,
        mutation: false,
        confirmed: false,
      });
    }).toThrow("TOOL_NOT_OFFERED");
  });

  it("requires confirmation and an idempotency key for offered mutations", () => {
    expect(() => {
      authorizeToolCall({
        offered: true,
        active: true,
        schemaValid: true,
        mutation: true,
        confirmed: false,
      });
    }).toThrow("TOOL_CONFIRMATION_REQUIRED");
    expect(() => {
      authorizeToolCall({
        offered: true,
        active: true,
        schemaValid: true,
        mutation: true,
        confirmed: true,
      });
    }).toThrow("IDEMPOTENCY_KEY_REQUIRED");
    expect(() => {
      authorizeToolCall({
        offered: true,
        active: true,
        schemaValid: true,
        mutation: true,
        confirmed: true,
        idempotencyKey: "f63f095d-3d53-49a2-a7e8-110a88690e9e",
      });
    }).not.toThrow();
  });

  it("validates arguments without coercing or adding defaults", () => {
    const input = { count: "2" };
    const result = validateToolArguments(
      {
        type: "object",
        additionalProperties: false,
        required: ["count"],
        properties: { count: { type: "integer", default: 1 } },
      },
      input,
    );
    expect(result).toMatchObject({ valid: false });
    expect(input).toEqual({ count: "2" });
  });

  it("accepts standard MCP formats while enforcing their values", () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["idempotencyKey"],
      properties: { idempotencyKey: { type: "string", format: "uuid" } },
    };

    expect(validateToolSchema(schema)).toBe(true);
    expect(
      validateToolArguments(schema, { idempotencyKey: "f63f095d-3d53-49a2-a7e8-110a88690e9e" }),
    ).toEqual({ valid: true });
    expect(validateToolArguments(schema, { idempotencyKey: "not-a-uuid" })).toMatchObject({
      valid: false,
    });
  });
});
