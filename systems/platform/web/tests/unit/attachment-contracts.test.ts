import { describe, expect, it } from "vitest";
import { attachmentStateSchema } from "@/lib/gov-agent/attachments/contracts";

describe("attachmentStateSchema", () => {
  it("accepts only server lifecycle states", () => {
    expect(attachmentStateSchema.options).toEqual([
      "uploading", "validating", "processing", "ready",
      "attached_to_form", "submitted", "rejected", "failed", "expired", "deleted",
    ]);
    expect(() => attachmentStateSchema.parse("selected")).toThrow();
    expect(() => attachmentStateSchema.parse("analysis_only")).toThrow();
  });
});
