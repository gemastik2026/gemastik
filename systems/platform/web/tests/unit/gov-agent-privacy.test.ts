import { describe, expect, it } from "vitest";
import {
  assertSafePayload,
  assertSafeWorkflowEngineSnapshot,
  redactCitizenText,
  safeEventMetadata,
} from "@/lib/gov-agent/privacy";

describe("redactCitizenText", () => {
  it("extracts NIK, email, and phone before model or persistence use", () => {
    expect(redactCitizenText(
      "NIK 3522010101010001 email a@b.go.id telepon +628123456789",
    )).toEqual({
      sanitized: "NIK [REDACTED:nik:1] email [REDACTED:email:1] telepon [REDACTED:phone:1]",
      extracted: [
        { fieldKey: "nik", value: "3522010101010001", marker: "[REDACTED:nik:1]" },
        { fieldKey: "email", value: "a@b.go.id", marker: "[REDACTED:email:1]" },
        { fieldKey: "phone", value: "+628123456789", marker: "[REDACTED:phone:1]" },
      ],
    });
  });

  it("assigns stable per-kind markers counting left to right", () => {
    expect(redactCitizenText(
      "3522010101010002 dan 3522010101010003",
    )).toEqual({
      sanitized: "[REDACTED:nik:1] dan [REDACTED:nik:2]",
      extracted: [
        { fieldKey: "nik", value: "3522010101010002", marker: "[REDACTED:nik:1]" },
        { fieldKey: "nik", value: "3522010101010003", marker: "[REDACTED:nik:2]" },
      ],
    });
  });

  it("handles Indonesian mobile prefixes", () => {
    expect(redactCitizenText("hubungi 081234567890")).toEqual({
      sanitized: "hubungi [REDACTED:phone:1]",
      extracted: [
        { fieldKey: "phone", value: "081234567890", marker: "[REDACTED:phone:1]" },
      ],
    });
  });

  it("returns empty arrays when nothing is found", () => {
    expect(redactCitizenText("Halo, apa kabar?")).toEqual({
      sanitized: "Halo, apa kabar?",
      extracted: [],
    });
  });
});

describe("assertSafePayload", () => {
  it("rejects raw sensitive values and forbidden keys in durable payloads", () => {
    expect(() => assertSafePayload({ state: "collecting_fields", nik: "3522010101010001" }))
      .toThrow("UNSAFE_DURABLE_PAYLOAD");
    expect(() => assertSafePayload({ state: "collecting_fields", sensitiveRefs: { nik: crypto.randomUUID() } }))
      .not.toThrow();
  });

  it("rejects objects with forbidden keys at any depth", () => {
    expect(() => assertSafePayload({ nested: { value: "secret" } })).toThrow("UNSAFE_DURABLE_PAYLOAD");
    expect(() => assertSafePayload({ nested: { ciphertext: "abc" } })).toThrow("UNSAFE_DURABLE_PAYLOAD");
    expect(() => assertSafePayload({ nested: { content: "abc" } })).not.toThrow();
    expect(() => assertSafePayload({ nested: { credential: "tok" } })).toThrow("UNSAFE_DURABLE_PAYLOAD");
  });

  it("rejects NIK patterns in string values", () => {
    expect(() => assertSafePayload({ state: "answering", info: "referensi NIK 3522010101010001" }))
      .toThrow("UNSAFE_DURABLE_PAYLOAD");
  });

  it("allows empty and clean payloads", () => {
    expect(() => assertSafePayload({})).not.toThrow();
    expect(() => assertSafePayload({ state: "completed" })).not.toThrow();
  });
});

describe("assertSafeWorkflowEngineSnapshot", () => {
  it("permits LlamaIndex structural fields", () => {
    expect(() => assertSafeWorkflowEngineSnapshot({
      queue: [], state: "running", version: 1,
      input: "clean text", output: { result: "ok" },
    })).not.toThrow();
  });

  it("rejects raw sensitive patterns in fields", () => {
    expect(() => assertSafeWorkflowEngineSnapshot({ output: { nik: "3522010101010001" } }))
      .toThrow("UNSAFE_DURABLE_PAYLOAD");
  });
});

describe("safeEventMetadata", () => {
  it("projects unknown values to strings, numbers, booleans, or null", () => {
    expect(safeEventMetadata({ a: "hello", b: 42, c: true, d: null, e: { nested: true } }))
      .toEqual({ a: "hello", b: 42, c: true, d: null });
  });

  it("strips undefined values", () => {
    expect(safeEventMetadata({ a: undefined })).toEqual({});
  });
});
