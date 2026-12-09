import { describe, expect, it } from "vitest";
import type { ClientAttachment } from "@/components/gov-agent/types";
import {
  isAttachmentBlockingSend,
  readyAttachmentIds,
} from "@/components/gov-agent/attachment-readiness";

function attachment(
  overrides: Partial<
    Pick<ClientAttachment, "clientId" | "attachmentId" | "uploadStatus" | "contextStatus">
  >,
): ClientAttachment {
  return {
    clientId: overrides.clientId ?? "client-1",
    file: new File(["file"], "document.pdf", { type: "application/pdf" }),
    uploadStatus: overrides.uploadStatus ?? "ready",
    contextStatus: overrides.contextStatus ?? "ready",
    progress: 100,
    attachmentId: overrides.attachmentId ?? "00000000-0000-4000-8000-000000000001",
    uploadUrl: null,
    idempotencyKey: "00000000-0000-4000-8000-000000000002",
    error: null,
  };
}

describe("attachment send readiness", () => {
  it("blocks uploads and parseable contexts that are still pending", () => {
    expect(isAttachmentBlockingSend({ uploadStatus: "uploading", contextStatus: "pending" })).toBe(
      true,
    );
    expect(isAttachmentBlockingSend({ uploadStatus: "ready", contextStatus: "pending" })).toBe(
      true,
    );
  });

  it("allows unsupported and parser-failed attachments after transport readiness", () => {
    expect(isAttachmentBlockingSend({ uploadStatus: "ready", contextStatus: "unavailable" })).toBe(
      false,
    );
    expect(isAttachmentBlockingSend({ uploadStatus: "ready", contextStatus: "failed" })).toBe(
      false,
    );
  });

  it("returns only transport-ready attachment IDs", () => {
    expect(
      readyAttachmentIds([
        attachment({ clientId: "ready", attachmentId: "00000000-0000-4000-8000-000000000003" }),
        attachment({
          clientId: "pending",
          attachmentId: "00000000-0000-4000-8000-000000000004",
          contextStatus: "pending",
        }),
        attachment({ clientId: "uploading", attachmentId: null, uploadStatus: "uploading" }),
      ]),
    ).toEqual(["00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000004"]);
  });
});
