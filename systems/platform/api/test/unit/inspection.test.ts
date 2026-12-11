import { describe, expect, it } from "vitest";
import {
  AttachmentInspectionError,
  inspectAttachment,
  MAX_ATTACHMENT_FILE_BYTES,
} from "../../src/attachments/inspection";

describe("attachment inspection", () => {
  it("detects PNG and JPEG bytes", () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    expect(inspectAttachment(png, "image/png").detectedMime).toBe("image/png");

    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
    expect(inspectAttachment(jpeg, "image/jpeg").detectedMime).toBe("image/jpeg");
  });

  it("preserves text/csv for UTF-8 CSV uploads", () => {
    const csv = new TextEncoder().encode("nama,nilai\nAndi,100\nBudi,90\n");
    expect(inspectAttachment(csv, "text/csv").detectedMime).toBe("text/csv");
    expect(inspectAttachment(csv, "application/vnd.ms-excel").detectedMime).toBe("text/csv");
  });

  it("rejects files exceeding 50 MiB", () => {
    const oversized = new Uint8Array(MAX_ATTACHMENT_FILE_BYTES + 1);
    expect(() => inspectAttachment(oversized, "text/plain")).toThrow(AttachmentInspectionError);
  });
});
