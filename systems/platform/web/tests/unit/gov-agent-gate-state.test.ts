import { describe, expect, it } from "vitest";
import { gateStateSchema } from "@/lib/gov-agent/contracts";

const BASE = {
  schemaVersion: 1,
  checklist: {
    fieldsComplete: false,
    consentRecorded: false,
    reviewAcknowledged: false,
    confirmationAccepted: false,
  },
  pendingPrompt: null,
  consentId: null,
  confirmationId: null,
  reviewVersion: 0,
  operation: null,
  operationId: null,
  pendingArguments: null,
  validationFingerprint: null,
} as const;

describe("gateStateSchema", () => {
  it("accepts a fresh gate state", () => {
    expect(() => gateStateSchema.parse(BASE)).not.toThrow();
  });

  it("accepts a gate state with a pending consent prompt and validated arguments", () => {
    const parsed = gateStateSchema.parse({
      ...BASE,
      checklist: { ...requiredValue(BASE.checklist), fieldsComplete: true },
      pendingPrompt: {
        kind: "consent",
        consentId: crypto.randomUUID(),
        purpose: "Pengajuan PPID",
        fields: ["nik", "nama"],
      },
      consentId: crypto.randomUUID(),
      operation: "ppid_submit_request",
      pendingArguments: { nik: "3201234567890001", nama: "Budi" },
    });
    expect(parsed.operation).toBe("ppid_submit_request");
  });

  it("rejects unknown keys and bad checklist shapes", () => {
    expect(() => gateStateSchema.parse({ ...BASE, extra: true })).toThrow();
    expect(() =>
      gateStateSchema.parse({
        ...BASE,
        checklist: { ...requiredValue(BASE.checklist), fieldsComplete: "yes" },
      }),
    ).toThrow();
  });

  it("round-trips through JSON", () => {
    const parsed = gateStateSchema.parse(JSON.parse(JSON.stringify(BASE)));
    expect(parsed).toEqual(BASE);
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
