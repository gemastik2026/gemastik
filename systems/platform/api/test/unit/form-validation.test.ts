import { describe, expect, it } from "vitest";
import {
  redactSecrets,
  validateFormChange,
  type RejectedChange,
} from "../../src/conversations/agent/form-drafts.service";
import type { FormFieldDefinition } from "../../src/conversations/agent/form-contract";

function field(overrides: Partial<FormFieldDefinition> = {}): FormFieldDefinition {
  return {
    path: "contoh",
    label: "Contoh",
    group: "detail",
    control: "text",
    required: false,
    options: [],
    hint: null,
    maxLength: null,
    aiHelp: ["draft"],
    aiWritable: true,
    secret: false,
    readOnly: false,
    ...overrides,
  };
}

function rejection(result: ReturnType<typeof validateFormChange>): RejectedChange {
  if (result.ok) throw new Error("expected a rejection");
  return result.rejected;
}

describe("per-field form validation", () => {
  it("accepts booleans for checkbox fields instead of rejecting the type", () => {
    const result = validateFormChange(field({ control: "checkbox" }), "contoh", true, {
      checkAiWritable: true,
    });
    expect(result).toEqual({ ok: true, change: { fieldKey: "contoh", value: true } });
  });

  it("keeps an institution aiWritable:false field writable manually", () => {
    const blocked = field({ aiWritable: false });
    expect(
      rejection(validateFormChange(blocked, "contoh", "Budi", { checkAiWritable: true })).code,
    ).toBe("FORM_FIELD_AI_NOT_WRITABLE");
    expect(validateFormChange(blocked, "contoh", "Budi", { checkAiWritable: false })).toEqual({
      ok: true,
      change: { fieldKey: "contoh", value: "Budi" },
    });
  });

  it("treats a missing aiWritable attribute as writable for old drafts", () => {
    const { aiWritable: _aiWritable, ...legacy } = field();
    const result: unknown = Reflect.apply(validateFormChange, undefined, [
      legacy,
      "contoh",
      "Budi",
      { checkAiWritable: true },
    ]);
    expect(result).toEqual({
      ok: true,
      change: { fieldKey: "contoh", value: "Budi" },
    });
  });

  it("removes sensitive values from nested payloads handed to the model", () => {
    expect(
      redactSecrets(
        {
          payload: { nama_lengkap: "Budi", nik: "3520010101010001", rincian: "Anggaran" },
          nama_lengkap: "Budi",
        },
        new Set(["nama_lengkap", "nik"]),
      ),
    ).toEqual({ payload: { rincian: "Anggaran" } });
  });

  it("rejects read-only, unknown, invalid options, and over-length fields", () => {
    expect(
      rejection(
        validateFormChange(field({ readOnly: true }), "contoh", "x", { checkAiWritable: true }),
      ).code,
    ).toBe("FORM_FIELD_READ_ONLY");
    expect(
      rejection(validateFormChange(undefined, "hilang", "x", { checkAiWritable: true })).code,
    ).toBe("FORM_FIELD_UNKNOWN");
    expect(
      rejection(
        validateFormChange(
          field({
            control: "select",
            options: [{ value: "a", label: "A" }],
          }),
          "contoh",
          "b",
          { checkAiWritable: true },
        ),
      ).code,
    ).toBe("FORM_FIELD_INVALID");
    expect(
      rejection(
        validateFormChange(field({ maxLength: 3 }), "contoh", "terlalu panjang", {
          checkAiWritable: true,
        }),
      ).code,
    ).toBe("FORM_FIELD_TOO_LONG");
  });
});
