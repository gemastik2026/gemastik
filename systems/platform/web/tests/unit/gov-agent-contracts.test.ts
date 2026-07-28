import { describe, expect, it } from "vitest";
import {
  publicWorkflowStateSchema,
  promptDescriptorSchema,
  streamEventSchema,
  turnRequestSchema,
} from "@/lib/gov-agent/contracts";

describe("reduced public workflow state", () => {
  it("accepts the SDK-era states and rejects the removed ones", () => {
    for (const state of [
      "active", "awaiting_consent", "awaiting_review", "awaiting_confirmation",
      "executing_tool", "completed", "handoff", "failed",
    ]) {
      expect(publicWorkflowStateSchema.parse(state)).toBe(state);
    }
    for (const removed of ["routing", "collecting_fields", "answering"]) {
      expect(() => publicWorkflowStateSchema.parse(removed)).toThrow();
    }
  });
});

describe("turn inputs", () => {
  it("accepts message and typed gate turns", () => {
    const base = { expectedVersion: 0, idempotencyKey: crypto.randomUUID() };
    expect(turnRequestSchema.parse({ ...base, input: { type: "message", text: "halo", attachmentIds: [] } }).input.type).toBe("message");
    expect(turnRequestSchema.parse({ ...base, input: { type: "consent", consentId: crypto.randomUUID(), accepted: true } }).input.type).toBe("consent");
    expect(turnRequestSchema.parse({ ...base, input: { type: "review", accepted: true } }).input.type).toBe("review");
    expect(turnRequestSchema.parse({ ...base, input: { type: "confirmation", confirmationId: crypto.randomUUID(), accepted: false } }).input.type).toBe("confirmation");
  });

  it("rejects the removed field turn type", () => {
    expect(() =>
      turnRequestSchema.parse({
        expectedVersion: 0,
        idempotencyKey: crypto.randomUUID(),
        input: { type: "field", fieldKey: "nik", value: "123" },
      }),
    ).toThrow();
  });
});

describe("prompt descriptors", () => {
  it("rejects the removed field prompt kind", () => {
    expect(() =>
      promptDescriptorSchema.parse({
        kind: "field", fieldKey: "nik", label: "NIK", fieldType: "text", required: true, options: [],
      }),
    ).toThrow();
  });

  it("accepts a review prompt with raw values", () => {
    const parsed = promptDescriptorSchema.parse({
      kind: "review",
      operation: "ppid_submit_request",
      reviewVersion: 0,
      fields: [{ fieldKey: "nik", label: "NIK", value: "3201234567890001" }],
    });
    expect(parsed.kind).toBe("review");
  });
});
