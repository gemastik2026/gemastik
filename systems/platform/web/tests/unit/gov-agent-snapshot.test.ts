import { describe, expect, it } from "vitest";
import { workflowSnapshotSchema } from "@/lib/gov-agent/contracts";

const BASE = {
  reviewVersion: null,
  operation: null,
};

describe("WorkflowSnapshot schema validation", () => {
  it("accepts a valid routing snapshot", () => {
    const snapshot = {
      schemaVersion: 1 as const,
      state: "routing",
      intent: null,
      selectedSkillId: null,
      sensitiveRefs: {},
      completedFields: [],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    };
    expect(() => workflowSnapshotSchema.parse(snapshot)).not.toThrow();
  });

  it("accepts a complete collecting_fields snapshot", () => {
    const snapshot = {
      schemaVersion: 1 as const,
      state: "collecting_fields",
      intent: "submit",
      selectedSkillId: "00000000-0000-4000-8000-000000000001",
      sensitiveRefs: { nik: "00000000-0000-4000-8000-000000000002" },
      completedFields: ["nik"],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    };
    expect(() => workflowSnapshotSchema.parse(snapshot)).not.toThrow();
  });

  it("accepts a snapshot with pending consent prompt", () => {
    const snapshot = {
      schemaVersion: 1 as const,
      state: "awaiting_consent",
      intent: "submit",
      selectedSkillId: "00000000-0000-4000-8000-000000000001",
      sensitiveRefs: {},
      completedFields: [],
      pendingPrompt: {
        kind: "consent" as const,
        consentId: "00000000-0000-4000-8000-000000000002",
        purpose: "Kumpulkan data untuk permohonan",
        fields: ["nik", "email"],
      },
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    };
    expect(() => workflowSnapshotSchema.parse(snapshot)).not.toThrow();
  });

  it("accepts an awaiting_review snapshot with pending review prompt", () => {
    const snapshot = {
      schemaVersion: 1 as const,
      state: "awaiting_review",
      intent: "submit",
      selectedSkillId: "00000000-0000-4000-8000-000000000001",
      sensitiveRefs: { nik: "00000000-0000-4000-8000-000000000002" },
      completedFields: ["nik", "email"],
      pendingPrompt: {
        kind: "review" as const,
        operation: "register:complaint",
        reviewVersion: 1,
        fields: [
          { fieldKey: "nik", label: "NIK", maskedValue: "************0001" },
        ],
      },
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    };
    expect(() => workflowSnapshotSchema.parse(snapshot)).not.toThrow();
  });

  it("rejects snapshot with raw NIK stored directly", () => {
    expect(() => workflowSnapshotSchema.parse({
      schemaVersion: 1,
      state: "collecting_fields",
      intent: "submit",
      selectedSkillId: null,
      sensitiveRefs: { nik: "3522010101010001" },
      completedFields: ["nik"],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    })).toThrow();
  });

  it("rejects snapshot with unknown state", () => {
    expect(() => workflowSnapshotSchema.parse({
      schemaVersion: 1,
      state: "unknown_state",
      intent: null,
      selectedSkillId: null,
      sensitiveRefs: {},
      completedFields: [],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    })).toThrow();
  });

  it("rejects snapshot with invalid fieldKey in completedFields", () => {
    expect(() => workflowSnapshotSchema.parse({
      schemaVersion: 1,
      state: "collecting_fields",
      intent: "submit",
      selectedSkillId: null,
      sensitiveRefs: {},
      completedFields: ["NIK"],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    })).toThrow();
  });

  it("round-trips snapshot through JSON serialization", () => {
    const snapshot = {
      schemaVersion: 1 as const,
      state: "awaiting_confirmation" as const,
      intent: "submit" as const,
      selectedSkillId: "00000000-0000-4000-8000-000000000001",
      sensitiveRefs: { nik: "00000000-0000-4000-8000-000000000002" },
      completedFields: ["nik", "email"],
      pendingPrompt: {
        kind: "confirmation" as const,
        confirmationId: "00000000-0000-4000-8000-000000000003",
        operation: "register:complaint",
        reviewVersion: 2,
        summary: "Kirim permohonan informasi?",
      },
      confirmationId: "00000000-0000-4000-8000-000000000003",
      mutationActionId: null,
      caseReference: null,
      reviewVersion: 2,
      operation: "register:complaint",
    };

    const serialized = JSON.parse(JSON.stringify(snapshot));
    const parsed = workflowSnapshotSchema.parse(serialized);
    expect(parsed).toEqual(snapshot);
  });

  it("accepts all valid states", () => {
    const validStates = [
      "routing", "answering", "awaiting_consent", "collecting_fields",
      "awaiting_review", "awaiting_confirmation", "executing_tool",
      "completed", "handoff", "failed",
    ];

    for (const state of validStates) {
      expect(() => workflowSnapshotSchema.parse({
        schemaVersion: 1,
        state,
        intent: null,
        selectedSkillId: null,
        sensitiveRefs: {},
        completedFields: [],
        pendingPrompt: null,
        confirmationId: null,
        mutationActionId: null,
        caseReference: null,
        ...BASE,
      })).not.toThrow();
    }
  });

  it("rejects invalid sensitiveRefs values (not UUID)", () => {
    expect(() => workflowSnapshotSchema.parse({
      schemaVersion: 1,
      state: "collecting_fields",
      intent: "submit",
      selectedSkillId: null,
      sensitiveRefs: { nik: "not-a-uuid" },
      completedFields: [],
      pendingPrompt: null,
      confirmationId: null,
      mutationActionId: null,
      caseReference: null,
      ...BASE,
    })).toThrow();
  });
});
