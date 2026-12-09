import { describe, expect, it } from "vitest";
import { validateDocumentPolicyDocument, validateDocumentPolicy } from "@/lib/mcp/document-policy";
import type { DocumentRequirement, OperationDocumentPolicy } from "@/lib/agents/types";

function validReq(): DocumentRequirement {
  return {
    fieldKey: "ktp_scan",
    label: "Scan KTP",
    required: true,
    minFiles: 1,
    maxFiles: 3,
    allowedMimeTypes: ["image/jpeg", "application/pdf"],
    maxBytesPerFile: 10_485_760,
    maxTotalBytes: 20_971_520,
    uploadMode: "direct",
    adapterPolicyRef: null,
  };
}

function validPolicy(): OperationDocumentPolicy {
  return {
    operation: "register:complaint",
    documentFields: [validReq()],
  };
}

describe("validateDocumentPolicyDocument", () => {
  it("accepts a valid document requirement", () => {
    const result = validateDocumentPolicyDocument(validReq());
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects an empty fieldKey", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), fieldKey: "" });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("fieldKey"))).toBe(true);
  });

  it("rejects a negative minFiles", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), minFiles: -1 });
    expect(result.valid).toBe(false);
  });

  it("rejects a negative maxFiles", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), maxFiles: -1 });
    expect(result.valid).toBe(false);
  });

  it("rejects a negative maxBytesPerFile", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), maxBytesPerFile: -1 });
    expect(result.valid).toBe(false);
  });

  it("rejects a negative maxTotalBytes", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), maxTotalBytes: -1 });
    expect(result.valid).toBe(false);
  });

  it("rejects minFiles > maxFiles", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), minFiles: 5, maxFiles: 3 });
    expect(result.valid).toBe(false);
  });

  it("rejects maxFiles > 10", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), maxFiles: 11 });
    expect(result.valid).toBe(false);
  });

  it("rejects maxBytesPerFile > 20MiB", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), maxBytesPerFile: 21_000_000 });
    expect(result.valid).toBe(false);
  });

  it("rejects maxTotalBytes > 40MiB", () => {
    const result = validateDocumentPolicyDocument({ ...validReq(), maxTotalBytes: 45_000_000 });
    expect(result.valid).toBe(false);
  });

  it("rejects unknown MIME types", () => {
    const result = validateDocumentPolicyDocument({
      ...validReq(),
      allowedMimeTypes: ["application/x-unknown"],
    });
    expect(result.valid).toBe(false);
  });

  it("accepts all standard MIME types", () => {
    const result = validateDocumentPolicyDocument({
      ...validReq(),
      allowedMimeTypes: [
        "image/jpeg",
        "image/png",
        "image/gif",
        "image/webp",
        "application/pdf",
        "text/plain",
        "text/csv",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ],
    });
    expect(result.valid).toBe(true);
  });
});

describe("validateDocumentPolicy", () => {
  it("accepts a valid policy", () => {
    const result = validateDocumentPolicy(validPolicy());
    expect(result.valid).toBe(true);
  });

  it("rejects duplicate fieldKeys within a policy", () => {
    const policy = validPolicy();
    policy.documentFields.push({ ...validReq(), fieldKey: "ktp_scan" });
    const result = validateDocumentPolicy(policy);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("duplikat") || e.includes("duplicate"))).toBe(true);
  });

  it("rejects an empty operation string", () => {
    const policy = validPolicy();
    policy.operation = "";
    const result = validateDocumentPolicy(policy);
    expect(result.valid).toBe(false);
  });

  it("accepts a policy with no documentFields", () => {
    const policy = validPolicy();
    policy.documentFields = [];
    const result = validateDocumentPolicy(policy);
    expect(result.valid).toBe(true);
  });
});
