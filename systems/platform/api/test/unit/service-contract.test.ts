import { describe, expect, it } from "vitest";
import {
  classifyTool,
  documentPolicyIssues,
  draftInputSchema,
  reviewFields,
  reviewMetadataSchema,
} from "../../src/conversations/agent/service-contract";

const ppidReview = {
  schemaVersion: 1,
  serviceName: "Permohonan informasi",
  action: "Kirim permohonan",
  consequence: "PPID mencatat permohonan resmi.",
  draftShape: "flat",
  fields: [
    { path: "nama_lengkap", label: "Nama lengkap" },
    { path: "nik", label: "NIK" },
  ],
  documents: [{ fieldKey: "ktp", label: "Identitas pemohon", required: true }],
  expiresInSeconds: 1_800,
};

describe("service contract", () => {
  it("uses only explicit operation-class metadata", () => {
    expect(
      classifyTool({
        name: "ppid.validate_information_request",
        metadata: {
          "gov.gemastik/operationRole": "validation",
          "gov.gemastik/operationClass": "draft",
        },
      }),
    ).toBe("draft");
    expect(
      classifyTool({
        name: "dukcapil.submit_birth_certificate",
        metadata: {
          "gov.gemastik/operationRole": "submission",
          "gov.gemastik/operationClass": "transaction",
        },
      }),
    ).toBe("transaction");
    expect(
      classifyTool({
        name: "custom.unknown",
        metadata: {},
      }),
    ).toBe("unknown");
    // A name that looks mutating is never used as a fallback class.
    expect(classifyTool({ name: "create_something", metadata: {} })).toBe("unknown");
  });

  it("removes file arguments and the idempotency key from the model schema", () => {
    const schema = draftInputSchema({
      toolName: "ppid.create_information_request",
      inputSchema: {
        type: "object",
        properties: {
          nama_lengkap: { type: "string" },
          nik: { type: "string" },
          idempotency_key: { type: "string" },
          ktp: { type: "object" },
        },
        required: ["nama_lengkap", "nik", "idempotency_key", "ktp"],
      },
      documentPolicy: {
        ktp: { required: true, format: ["pdf"], maxBytes: 5_242_880 },
      },
      draftShape: "flat",
    });
    const properties = schema.properties as Record<string, unknown>;
    expect(properties).toHaveProperty("attachments");
    expect(properties).not.toHaveProperty("ktp");
    expect(properties).not.toHaveProperty("idempotency_key");
    expect(schema.required).toEqual(expect.arrayContaining(["nama_lengkap", "nik"]));
  });

  it("keeps a nested payload and drops institution document bytes", () => {
    const schema = draftInputSchema({
      toolName: "dukcapil.submit_birth_certificate",
      inputSchema: {
        type: "object",
        properties: {
          payload: { type: "object" },
          documents: { type: "array" },
          idempotency_key: { type: "string" },
        },
        required: ["payload", "documents", "idempotency_key"],
      },
      documentPolicy: {
        family_card: { required: true, format: ["pdf"], maxBytes: 5_242_880 },
      },
      draftShape: "payload_documents",
    });
    const properties = schema.properties as Record<string, unknown>;
    expect(properties).toHaveProperty("payload");
    expect(properties).toHaveProperty("attachments");
    expect(properties).not.toHaveProperty("documents");
  });

  it("points to the document that needs replacing", () => {
    const policy = {
      ktp: { required: true, format: ["pdf", "png"], maxBytes: 1_000 },
    };
    expect(
      documentPolicyIssues({
        policy,
        fieldKey: "ktp",
        displayName: "identitas.txt",
        detectedMime: "text/plain",
        byteSize: 10,
      }),
    ).toEqual(["identitas.txt harus berformat pdf/png untuk ktp."]);
    expect(
      documentPolicyIssues({
        policy,
        fieldKey: "ktp",
        displayName: "identitas.png",
        detectedMime: "image/png",
        byteSize: 2_000,
      }),
    ).toEqual(["identitas.png melebihi batas 0 MiB untuk ktp."]);
    expect(
      documentPolicyIssues({
        policy,
        fieldKey: "ktp",
        displayName: "identitas.png",
        detectedMime: "image/png",
        byteSize: 900,
      }),
    ).toEqual([]);
  });

  it("builds review fields from declared paths and keeps unknown payload keys", () => {
    const review = reviewMetadataSchema.parse(ppidReview);
    expect(
      reviewFields({
        metadata: review,
        payload: { nama_lengkap: "Siti", nik: "3500", extra: "ignored" },
      }),
    ).toEqual([
      { fieldKey: "nama_lengkap", label: "Nama lengkap", value: "Siti" },
      { fieldKey: "nik", label: "NIK", value: "3500" },
    ]);

    const fallback = reviewFields({
      metadata: { ...review, fields: [] },
      payload: { nama_lengkap: "Siti" },
    });
    expect(fallback).toEqual([{ fieldKey: "nama_lengkap", label: "Nama lengkap", value: "Siti" }]);
  });
});
