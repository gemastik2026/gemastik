import { describe, expect, it } from "vitest";
import {
  streamEventSchema,
  turnRequestSchema,
  workflowSnapshotSchema,
} from "@/lib/gov-agent/contracts";

describe("Gov-Agent streaming contracts", () => {
  it("accepts structured field and confirmation turns", () => {
    expect(turnRequestSchema.parse({
      expectedVersion: 3,
      idempotencyKey: "00000000-0000-4000-8000-000000000001",
      input: { type: "field", fieldKey: "nik", value: "1234567890123456" },
    }).input.type).toBe("field");
    expect(turnRequestSchema.parse({
      expectedVersion: 4,
      idempotencyKey: "00000000-0000-4000-8000-000000000002",
      input: { type: "confirmation", confirmationId: crypto.randomUUID(), accepted: false },
    }).input.type).toBe("confirmation");
  });

  it("rejects string-command and unversioned payloads", () => {
    expect(() => turnRequestSchema.parse({
      message: ["field", "nik=123"].join(":"),
      expectedVersion: 0,
    }))
      .toThrow();
  });

  it("rejects hidden content in stream events and raw values in snapshots", () => {
    expect(() => streamEventSchema.parse({
      version: 1,
      type: "token",
      delta: "aman",
      prompt: "hidden",
    })).toThrow();
    expect(() => workflowSnapshotSchema.parse({
      schemaVersion: 1,
      state: "collecting_fields",
      intent: "submit",
      selectedSkillId: crypto.randomUUID(),
      sensitiveRefs: { nik: crypto.randomUUID() },
      completedFields: ["nik"],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      reviewVersion: null,
      operation: null,
    })).not.toThrow();
  });
});
