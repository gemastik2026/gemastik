import { describe, expect, it } from "vitest";
import { sanitizeRuntimeEvent } from "@/lib/citizen-runtime/sanitize";

const markers: Record<string, string> = {
  nik: "3173010101010001",
  bearer: "Bearer contract-secret-value",
  jwt: "eyJabcdefgh.ijklmnop.qrstuvwx",
  document: "%PDF-1.4 PRIVATE-MARKER",
  prompt: "SYSTEM-PROMPT-PRIVATE-MARKER",
  transcript: "TRANSCRIPT-PRIVATE-MARKER",
};

describe("sanitizeRuntimeEvent", () => {
  it.each(Object.entries(markers))("rejects %s at any depth", (_name, marker) => {
    expect(() => sanitizeRuntimeEvent({ safe: { nested: [marker] } })).toThrow("SENSITIVE_VALUE");
  });

  it("passes clean events through", () => {
    expect(sanitizeRuntimeEvent({ safe: { nested: ["clean data"] } })).toEqual({ safe: { nested: ["clean data"] } });
  });
});
