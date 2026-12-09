import { describe, expect, it } from "vitest";
import { validateDocumentPolicy } from "@/lib/mcp/document-policy";
import {
  allDocumentPolicies,
  ktpDocumentPolicy,
  formDocumentPolicy,
} from "@/tests/fixtures/mcp-document-policies";

describe("PPID attachment form - document policy validation", () => {
  it("validates KTP document policy", () => {
    const result = validateDocumentPolicy(ktpDocumentPolicy);
    expect(result.valid).toBe(true);
  });

  it("validates form document policy", () => {
    const result = validateDocumentPolicy(formDocumentPolicy);
    expect(result.valid).toBe(true);
  });

  it("validates all fixture document policies", () => {
    for (const policy of allDocumentPolicies) {
      const result = validateDocumentPolicy(policy);
      expect(result.valid, `Policy ${policy.operation} failed: ${result.errors.join(", ")}`).toBe(
        true,
      );
    }
  });

  it("rejects a policy with missing operation", () => {
    const result = validateDocumentPolicy({
      operation: "",
      documentFields: [
        {
          fieldKey: "doc",
          label: "Doc",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/jpeg"],
          maxBytesPerFile: 1_048_576,
          maxTotalBytes: 1_048_576,
          uploadMode: "direct" as const,
          adapterPolicyRef: null,
        },
      ],
    });
    expect(result.valid).toBe(false);
  });

  it("rejects a policy with invalid upload mode", () => {
    const result = validateDocumentPolicy({
      operation: "test:operation",
      documentFields: [
        {
          fieldKey: "doc",
          label: "Doc",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/jpeg"],
          maxBytesPerFile: 1_048_576,
          maxTotalBytes: 1_048_576,
          uploadMode: "invalid_mode" as unknown as "direct",
          adapterPolicyRef: null,
        },
      ],
    });
    expect(result.valid).toBe(false);
  });

  it("rejects a policy with duplicate field keys", () => {
    const result = validateDocumentPolicy({
      operation: "test:duplicate",
      documentFields: [
        {
          fieldKey: "dup",
          label: "First",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/jpeg"],
          maxBytesPerFile: 1_048_576,
          maxTotalBytes: 1_048_576,
          uploadMode: "direct" as const,
          adapterPolicyRef: null,
        },
        {
          fieldKey: "dup",
          label: "Second",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/jpeg"],
          maxBytesPerFile: 1_048_576,
          maxTotalBytes: 1_048_576,
          uploadMode: "direct" as const,
          adapterPolicyRef: null,
        },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("duplikat"))).toBe(true);
  });

  it("rejects a policy with minFiles > maxFiles", () => {
    const result = validateDocumentPolicy({
      operation: "test:range",
      documentFields: [
        {
          fieldKey: "doc",
          label: "Doc",
          required: true,
          minFiles: 5,
          maxFiles: 3,
          allowedMimeTypes: ["image/jpeg"],
          maxBytesPerFile: 1_048_576,
          maxTotalBytes: 1_048_576,
          uploadMode: "direct" as const,
          adapterPolicyRef: null,
        },
      ],
    });
    expect(result.valid).toBe(false);
  });
});

describe("PPID attachment form - policy operations are generic", () => {
  it("handles direct upload mode", () => {
    const policy = allDocumentPolicies.find((p) => p.operation === "register:complaint");
    expect(policy).toBeDefined();
    expect(policy!.documentFields[0].uploadMode).toBe("direct");
  });

  it("handles upload_intent mode", () => {
    const policy = allDocumentPolicies.find((p) => p.operation === "submit:form");
    expect(policy).toBeDefined();
    expect(policy!.documentFields[0].uploadMode).toBe("upload_intent");
  });

  it("handles opaque_reference mode", () => {
    const policy = allDocumentPolicies.find((p) => p.operation === "verify:identity");
    expect(policy).toBeDefined();
    expect(policy!.documentFields[0].uploadMode).toBe("opaque_reference");
  });

  it("all non-PPID fixtures have non-ppid operation names", () => {
    for (const policy of allDocumentPolicies) {
      expect(policy.operation).not.toContain("ppid");
    }
  });

  it("all non-PPID fixtures use standard mime types", () => {
    for (const policy of allDocumentPolicies) {
      for (const field of policy.documentFields) {
        for (const mime of field.allowedMimeTypes) {
          expect(mime).toMatch(/^(image|application|text)\//);
        }
      }
    }
  });
});
