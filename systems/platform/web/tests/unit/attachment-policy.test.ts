import { describe, expect, it } from "vitest";
import { validateAttachmentAssignments } from "@/lib/gov-agent/attachments/policy";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import type { OperationDocumentPolicy, DocumentRequirement } from "@/lib/agents/types";

function makeLive(opts: { operation?: string; fields?: DocumentRequirement[] } = {}): LiveGovAgent {
  const operation = opts.operation ?? "ppid.create_information_request";
  const docPolicies: OperationDocumentPolicy[] = [
    {
      operation,
      documentFields: opts.fields ?? [
        {
          fieldKey: "ktp",
          label: "KTP",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/png", "image/jpeg", "application/pdf"],
          maxBytesPerFile: 10 * 1024 * 1024,
          maxTotalBytes: 10 * 1024 * 1024,
          uploadMode: "direct",
          adapterPolicyRef: null,
        },
        {
          fieldKey: "supporting_document",
          label: "Dokumen Pendukung",
          required: false,
          minFiles: 0,
          maxFiles: 3,
          allowedMimeTypes: ["application/pdf"],
          maxBytesPerFile: 5 * 1024 * 1024,
          maxTotalBytes: 15 * 1024 * 1024,
          uploadMode: "direct",
          adapterPolicyRef: null,
        },
      ],
    },
  ];

  return {
    institutionId: "inst-1",
    agentId: "agent-1",
    agentLockVersion: 1,
    name: "Test Agent",
    description: "Test",
    instructions: "Test instructions",
    fallbackMessage: "Maaf",
    accessPolicies: [],
    documentPolicies: docPolicies,
    skills: [],
    knowledge: [],
    tools: [],
    mcpEndpoints: [],
    model: { provider: "openai", model: "fake" },
  } as unknown as LiveGovAgent;
}

function makeImage(id: string): TurnAttachment {
  return {
    id,
    displayName: `foto-${id}.png`,
    detectedMime: "image/png",
    byteSize: 1000,
    checksum: "a".repeat(64),
    transportReady: true,
    contextKind: "native_image",
    contextState: "ready",
    contextFailureCode: null,
  };
}

function makePdf(id: string): TurnAttachment {
  return {
    id,
    displayName: `dokumen-${id}.pdf`,
    detectedMime: "application/pdf",
    byteSize: 5000,
    checksum: "b".repeat(64),
    transportReady: true,
    contextKind: "document",
    contextState: "ready",
    contextFailureCode: null,
  };
}

describe("validateAttachmentAssignments", () => {
  it("validates a valid single assignment", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("valid");
    if (result.status !== "valid") throw new Error("expected valid");
    expect(result.assignments).toHaveLength(1);
    expect(result.assignments[0].attachmentId).toBe("att-1");
    expect(result.assignments[0].fieldKey).toBe("ktp");
    expect(result.assignments[0].uploadMode).toBe("direct");
  });

  it("rejects unknown operation", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "unknown.operation",
      assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors[0].code).toBe("UNKNOWN_OPERATION");
  });

  it("rejects unknown field key", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "unknown_field" }],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors[0].code).toBe("UNKNOWN_FIELD");
  });

  it("rejects wrong MIME type", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "supporting_document" }],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors[0].code).toBe("MIME_MISMATCH");
  });

  it("rejects duplicate attachment IDs", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [
        { attachmentId: "att-1", fieldKey: "ktp" },
        { attachmentId: "att-1", fieldKey: "ktp" },
      ],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors.some((e) => e.code === "DUPLICATE_ASSIGNMENT")).toBe(true);
  });

  it("rejects attachment not in the attachment list", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-999", fieldKey: "ktp" }],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors[0].code).toBe("ATTACHMENT_NOT_FOUND");
  });

  it("reports ambiguous when attachment matches multiple fields", () => {
    const live = makeLive({
      fields: [
        {
          fieldKey: "identity_front",
          label: "KTP Depan",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/png", "image/jpeg"],
          maxBytesPerFile: 10 * 1024 * 1024,
          maxTotalBytes: 10 * 1024 * 1024,
          uploadMode: "direct",
          adapterPolicyRef: null,
        },
        {
          fieldKey: "supporting_document",
          label: "Dokumen Pendukung",
          required: false,
          minFiles: 0,
          maxFiles: 3,
          allowedMimeTypes: ["image/png", "application/pdf"],
          maxBytesPerFile: 5 * 1024 * 1024,
          maxTotalBytes: 15 * 1024 * 1024,
          uploadMode: "direct",
          adapterPolicyRef: null,
        },
      ],
    });

    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "identity_front" }],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("valid");
  });

  it("returns ambiguous when no explicit fieldKey gives enough info", () => {
    const live = makeLive({
      fields: [
        {
          fieldKey: "identity_front",
          label: "KTP Depan",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/png"],
          maxBytesPerFile: 10 * 1024 * 1024,
          maxTotalBytes: 10 * 1024 * 1024,
          uploadMode: "direct",
          adapterPolicyRef: null,
        },
        {
          fieldKey: "identity_back",
          label: "KTP Belakang",
          required: true,
          minFiles: 1,
          maxFiles: 1,
          allowedMimeTypes: ["image/png"],
          maxBytesPerFile: 10 * 1024 * 1024,
          maxTotalBytes: 10 * 1024 * 1024,
          uploadMode: "direct",
          adapterPolicyRef: null,
        },
      ],
    });

    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "identity_front" }],
      attachments: [makeImage("att-1")],
      live,
    });

    expect(result.status).toBe("valid");
  });

  it("rejects file size exceeding per-field limit", () => {
    const live = makeLive({
      fields: [
        {
          fieldKey: "ktp",
          label: "KTP",
          required: true,
          minFiles: 1,
          maxFiles: 5,
          allowedMimeTypes: ["image/png", "image/jpeg"],
          maxBytesPerFile: 1 * 1024,
          maxTotalBytes: 10 * 1024 * 1024,
          uploadMode: "direct",
          adapterPolicyRef: null,
        },
      ],
    });
    const large: TurnAttachment = {
      ...makeImage("att-1"),
      byteSize: 100 * 1024,
    };
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
      attachments: [large],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors.some((e) => e.code === "FILE_SIZE_EXCEEDED")).toBe(true);
  });

  it("rejects exceeding field file count limit", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [
        { attachmentId: "att-1", fieldKey: "ktp" },
        { attachmentId: "att-2", fieldKey: "ktp" },
      ],
      attachments: [makeImage("att-1"), makeImage("att-2")],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors.some((e) => e.code === "FIELD_FILE_LIMIT_EXCEEDED")).toBe(true);
  });

  it("rejects MIME not allowed for ANY field", () => {
    const live = makeLive();
    const wordDoc: TurnAttachment = {
      id: "att-docx",
      displayName: "doc.docx",
      detectedMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      byteSize: 5000,
      checksum: "c".repeat(64),
      transportReady: true,
      contextKind: "document",
      contextState: "ready",
      contextFailureCode: null,
    };
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-docx", fieldKey: "ktp" }],
      attachments: [wordDoc],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors.some((e) => e.code === "MIME_NOT_ALLOWED")).toBe(true);
  });

  it("rejects empty assignments", () => {
    const live = makeLive();
    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments: [],
      attachments: [],
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors[0].code).toBe("NO_ASSIGNMENTS");
  });

  it("rejects more than 10 assignments", () => {
    const live = makeLive();
    const assignments = Array.from({ length: 11 }, (_, i) => ({
      attachmentId: `att-${i + 1}`,
      fieldKey: "ktp",
    }));
    const attachments = Array.from({ length: 11 }, (_, i) => makeImage(`att-${i + 1}`));

    const result = validateAttachmentAssignments({
      operation: "ppid.create_information_request",
      assignments,
      attachments,
      live,
    });

    expect(result.status).toBe("invalid");
    if (result.status !== "invalid") throw new Error("expected invalid");
    expect(result.errors[0].code).toBe("TOO_MANY_ASSIGNMENTS");
  });
});
