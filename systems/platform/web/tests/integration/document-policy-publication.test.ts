import { describe, expect, it } from "vitest";
import { validateDocumentPolicyDocument, validateDocumentPolicy } from "@/lib/mcp/document-policy";

describe("document-policy-publication integration", () => {
  it("validates a document policy end-to-end", () => {
    const policy = {
      operation: "register:complaint",
      documentFields: [
        {
          fieldKey: "ktp_scan",
          label: "Scan KTP",
          required: true,
          minFiles: 1,
          maxFiles: 3,
          allowedMimeTypes: ["image/jpeg", "application/pdf"],
          maxBytesPerFile: 10_485_760,
          maxTotalBytes: 20_971_520,
          uploadMode: "direct" as const,
          adapterPolicyRef: null,
        },
      ],
    };
    const result = validateDocumentPolicy(policy);
    expect(result.valid).toBe(true);
  });

  it("rejects a document policy with multiple validation failures", () => {
    const policy = {
      operation: "",
      documentFields: [
        {
          fieldKey: "doc",
          label: "Document",
          required: true,
          minFiles: 5,
          maxFiles: 3,
          allowedMimeTypes: ["application/x-unknown"],
          maxBytesPerFile: 25_000_000,
          maxTotalBytes: 50_000_000,
          uploadMode: "direct" as const,
          adapterPolicyRef: null,
        },
      ],
    };
    const result = validateDocumentPolicy(policy);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThanOrEqual(1);
  });
});
