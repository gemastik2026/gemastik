import { describe, expect, it } from "vitest";
import {
  citizenCommandEnvelopeSchema,
  publicCaseSummarySchema,
  publicCaseViewSchema,
  publicCasePageSchema,
  publicDocumentViewSchema,
  publicUploadIntentViewSchema,
  type RuntimeCommand,
} from "@/lib/runtime/types";

describe("RuntimeCommand discriminants", () => {
  const VALID_COMMANDS: { label: string; command: RuntimeCommand }[] = [
    { label: "message.send", command: { type: "message.send" as const, text: "hello" } },
    {
      label: "consent.decide",
      command: { type: "consent.decide" as const, consentId: "c1", accepted: true },
    },
    {
      label: "field.submit",
      command: { type: "field.submit" as const, fieldKey: "name", value: "Alice" },
    },
    { label: "review.edit", command: { type: "review.edit" as const, fieldKey: "name" } },
    { label: "review.accept", command: { type: "review.accept" as const } },
    {
      label: "action.confirm",
      command: { type: "action.confirm" as const, confirmationId: "cf1" },
    },
    { label: "case.refresh", command: { type: "case.refresh" as const, caseReference: "abc" } },
    { label: "handoff.request", command: { type: "handoff.request" as const } },
    { label: "session.reset", command: { type: "session.reset" as const } },
  ];

  it.each(VALID_COMMANDS)("accepts $label", ({ command }) => {
    const result = citizenCommandEnvelopeSchema.safeParse({
      expectedRevision: 1,
      command,
    });
    expect(result.success, `expected '${command.type}' to be valid`).toBe(true);
  });

  const FORBIDDEN_DRAFT_LIKE = [
    "draftId",
    "versionId",
    "draftSelector",
    "versionSelector",
    "publishId",
  ];

  it.each(FORBIDDEN_DRAFT_LIKE)("rejects extra field %s on citizen command envelope", (field) => {
    const result = citizenCommandEnvelopeSchema.safeParse({
      expectedRevision: 1,
      command: { type: "message.send", text: "hello" },
      [field]: "should-not-exist",
    });
    expect(result.success).toBe(false);
  });
});

describe("CitizenCommandEnvelope max input", () => {
  it("rejects message text exceeding maximum length", () => {
    const result = citizenCommandEnvelopeSchema.safeParse({
      expectedRevision: 1,
      command: { type: "message.send", text: "x".repeat(10001) },
    });
    expect(result.success).toBe(false);
  });

  it("rejects command envelope with negative revision", () => {
    const result = citizenCommandEnvelopeSchema.safeParse({
      expectedRevision: -1,
      command: { type: "session.reset" },
    });
    expect(result.success).toBe(false);
  });
});

describe("Public-case allowlist", () => {
  it("rejects NIK in PublicCaseSummary", () => {
    const base = {
      selectionHandle: "sh_abc",
      caseType: "application" as const,
      registrationNumber: "2025/001",
      submittedAt: "2025-06-01T00:00:00Z",
      applicantName: "Alice",
      subject: "KTP",
      status: { code: "active", label: "Active", actor: "system", nextAction: "none" },
    };
    expect(publicCaseSummarySchema.safeParse({ ...base, nik: "1234567890" }).success).toBe(false);
  });

  it("rejects email in PublicCaseSummary", () => {
    const base = {
      selectionHandle: "sh_abc",
      caseType: "application" as const,
      registrationNumber: "2025/001",
      submittedAt: "2025-06-01T00:00:00Z",
      applicantName: "Alice",
      subject: "KTP",
      status: { code: "active", label: "Active", actor: "system", nextAction: "none" },
    };
    expect(publicCaseSummarySchema.safeParse({ ...base, email: "a@b.com" }).success).toBe(false);
  });

  it("rejects storagePath in PublicDocumentView", () => {
    const base = {
      reference: "doc_1",
      title: "Surat",
      fileName: "surat.pdf",
      mediaType: "application/pdf",
      sizeBytes: 1024,
      downloadHref: "/files/surat.pdf",
    };
    expect(publicDocumentViewSchema.safeParse({ ...base, storagePath: "bucket/key" }).success).toBe(
      false,
    );
  });

  it("rejects uploadToken in PublicDocumentView", () => {
    const base = {
      reference: "doc_1",
      title: "Surat",
      fileName: "surat.pdf",
      mediaType: "application/pdf",
      sizeBytes: 1024,
      downloadHref: "/files/surat.pdf",
    };
    expect(publicDocumentViewSchema.safeParse({ ...base, uploadToken: "tok_secret" }).success).toBe(
      false,
    );
  });

  it("rejects institutionId in PublicCaseView fields or top-level", () => {
    const base = {
      platformReference: "pf_1",
      registrationNumber: "2025/001",
      submittedAt: "2025-06-01T00:00:00Z",
      applicantName: "Alice",
      subject: "KTP",
      status: { code: "active", label: "Active", actor: "system", nextAction: "none" },
      caseType: "application" as const,
      fields: [],
      timeline: [],
      documents: [],
      receipt: null,
      refreshedAt: "2025-06-01T00:00:00Z",
    };
    expect(publicCaseViewSchema.safeParse({ ...base, institutionId: "inst_1" }).success).toBe(
      false,
    );
  });

  it("rejects agentId in PublicCaseView", () => {
    const base = {
      platformReference: "pf_1",
      registrationNumber: "2025/001",
      submittedAt: "2025-06-01T00:00:00Z",
      applicantName: "Alice",
      subject: "KTP",
      status: { code: "active", label: "Active", actor: "system", nextAction: "none" },
      caseType: "application" as const,
      fields: [],
      timeline: [],
      documents: [],
      receipt: null,
      refreshedAt: "2025-06-01T00:00:00Z",
    };
    expect(publicCaseViewSchema.safeParse({ ...base, agentId: "ag_1" }).success).toBe(false);
  });

  it("rejects versionId in PublicCasePage items", () => {
    const baseItem = {
      selectionHandle: "sh_abc",
      caseType: "application" as const,
      registrationNumber: "2025/001",
      submittedAt: "2025-06-01T00:00:00Z",
      applicantName: "Alice",
      subject: "KTP",
      status: { code: "active", label: "Active", actor: "system", nextAction: "none" },
    };
    const result = publicCasePageSchema.safeParse({
      items: [{ ...baseItem, versionId: "ver_1" }],
      nextCursor: null,
    });
    expect(result.success).toBe(false);
  });
});

describe("PublicCaseSummary selectionHandle opaque", () => {
  it("exposes selectionHandle as a plain string", () => {
    const result = publicCaseSummarySchema.safeParse({
      selectionHandle: "sh_opaque_abc123",
      caseType: "application",
      registrationNumber: "2025/001",
      submittedAt: "2025-06-01T00:00:00Z",
      applicantName: "Alice",
      subject: "KTP",
      status: { code: "active", label: "Active", actor: "system", nextAction: "none" },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(typeof result.data.selectionHandle).toBe("string");
    }
  });

  it("rejects selectionHandle as object or structured value", () => {
    const result = publicCaseSummarySchema.safeParse({
      selectionHandle: { id: "sh_abc", token: "xyz" },
      caseType: "application",
      registrationNumber: "2025/001",
      submittedAt: "2025-06-01T00:00:00Z",
      applicantName: "Alice",
      subject: "KTP",
      status: { code: "active", label: "Active", actor: "system", nextAction: "none" },
    });
    expect(result.success).toBe(false);
  });
});

describe("PublicDocumentView download href only", () => {
  it("provides downloadHref string", () => {
    const result = publicDocumentViewSchema.safeParse({
      reference: "doc_1",
      title: "Surat",
      fileName: "surat.pdf",
      mediaType: "application/pdf",
      sizeBytes: 1024,
      downloadHref: "https://files.example.com/surat.pdf",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(typeof result.data.downloadHref).toBe("string");
    }
  });

  it("rejects extra field like content or data", () => {
    const base = {
      reference: "doc_1",
      title: "Surat",
      fileName: "surat.pdf",
      mediaType: "application/pdf",
      sizeBytes: 1024,
      downloadHref: "/files/surat.pdf",
    };
    expect(publicDocumentViewSchema.safeParse({ ...base, content: "base64..." }).success).toBe(
      false,
    );
    expect(publicDocumentViewSchema.safeParse({ ...base, data: new Uint8Array() }).success).toBe(
      false,
    );
  });
});

describe("PublicUploadIntentView schema", () => {
  it("accepts a valid upload intent", () => {
    const result = publicUploadIntentViewSchema.safeParse({
      reference: "up_1",
      method: "PUT",
      uploadUrl: "https://storage.example.com/upload",
      headers: { "Content-Type": "application/pdf" },
      expiresAt: "2025-06-02T00:00:00Z",
    });
    expect(result.success).toBe(true);
  });

  it("rejects upload intent with extra field like storagePath", () => {
    const result = publicUploadIntentViewSchema.safeParse({
      reference: "up_1",
      method: "PUT",
      uploadUrl: "https://storage.example.com/upload",
      headers: { "Content-Type": "application/pdf" },
      expiresAt: "2025-06-02T00:00:00Z",
      storagePath: "bucket/private/key",
    });
    expect(result.success).toBe(false);
  });
});
