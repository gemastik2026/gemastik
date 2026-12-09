import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("MCP attachment transfer mode contract", () => {
  const transferModeSchema = z.enum(["direct", "upload_intent", "opaque_reference"]);

  it("validates three known transfer modes", () => {
    expect(transferModeSchema.parse("direct")).toBe("direct");
    expect(transferModeSchema.parse("upload_intent")).toBe("upload_intent");
    expect(transferModeSchema.parse("opaque_reference")).toBe("opaque_reference");
  });

  it("rejects unknown transfer mode", () => {
    expect(() => transferModeSchema.parse("unknown_mode")).toThrow();
  });

  it("document envelope shape matches contract", () => {
    const envelopeSchema = z
      .object({
        fieldKey: z.string(),
        filename: z.string(),
        mimeType: z.string(),
        byteSize: z.number().int().nonnegative(),
        checksum: z.string().length(64),
        contentBase64: z.string(),
      })
      .strict();

    const envelope = {
      fieldKey: "ktp_scan",
      filename: "ktp.jpg",
      mimeType: "image/jpeg",
      byteSize: 500_000,
      checksum: "a".repeat(64),
      contentBase64: "SGVsbG8=",
    };

    expect(() => envelopeSchema.parse(envelope)).not.toThrow();
  });

  it("delivery record shape matches contract", () => {
    const deliveryRecordSchema = z
      .object({
        id: z.string(),
        attachmentId: z.string(),
        operation: z.string(),
        publishedVersionId: z.string(),
        idempotencyKey: z.string(),
        mode: transferModeSchema,
        outcome: z.enum(["success", "failed", "unknown"]),
        createdAt: z.iso.datetime(),
      })
      .strict();

    const record = {
      id: "del-1",
      attachmentId: "att-1",
      operation: "register:complaint",
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      mode: "direct",
      outcome: "success",
      createdAt: new Date().toISOString(),
    };

    expect(() => deliveryRecordSchema.parse(record)).not.toThrow();
  });

  it("dispatch result shape matches contract", () => {
    const dispatchResultSchema = z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("success"),
          mode: transferModeSchema,
          deliveryId: z.string().optional(),
          toolResult: z.any().optional(),
        })
        .strict(),
      z
        .object({
          status: z.literal("failed"),
          code: z.string(),
          message: z.string().optional(),
        })
        .strict(),
      z
        .object({
          status: z.literal("unknown"),
          verificationHint: z.string().optional(),
        })
        .strict(),
    ]);

    const success = { status: "success" as const, mode: "direct" as const };
    const failed = { status: "failed" as const, code: "NOT_OWNED" };
    const unknown = { status: "unknown" as const };

    expect(() => dispatchResultSchema.parse(success)).not.toThrow();
    expect(() => dispatchResultSchema.parse(failed)).not.toThrow();
    expect(() => dispatchResultSchema.parse(unknown)).not.toThrow();
  });
});
