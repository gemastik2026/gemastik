import "server-only";

import type { AttachmentRepository } from "./repository";
import type { LiveGovAgent } from "../live-agent";
import type { TurnAttachment } from "./runtime";
import { validateAttachmentAssignments, type AttachmentAssignment, type ValidatedAttachmentAssignment } from "./policy";
import { readTurnAttachmentArtifacts } from "./runtime";

export async function prepareMcpAttachments(input: {
  conversationId: string;
  operation: string;
  assignments: AttachmentAssignment[];
  expectedReviewVersion: number;
  attachments: TurnAttachment[];
  live: LiveGovAgent;
  repository: AttachmentRepository;
}): Promise<
  | { status: "prepared"; reviewVersion: number; assignments: ValidatedAttachmentAssignment[] }
  | { status: "ambiguous"; choices: Array<{ attachmentId: string; fieldKeys: string[] }> }
  | { status: "invalid"; errors: Array<{ code: string; message: string }> }
> {
  const validation = validateAttachmentAssignments({
    operation: input.operation,
    assignments: input.assignments,
    attachments: input.attachments,
    live: input.live,
  });

  if (validation.status === "ambiguous") {
    return { status: "ambiguous", choices: validation.choices };
  }

  if (validation.status === "invalid") {
    return { status: "invalid", errors: validation.errors };
  }

  const reviewVersion = await input.repository.replaceReview({
    conversationId: input.conversationId,
    operation: input.operation,
    expectedReviewVersion: input.expectedReviewVersion,
    assignments: input.assignments,
  });

  return {
    status: "prepared",
    reviewVersion,
    assignments: validation.assignments,
  };
}

export async function readTurnAttachments(input: {
  conversationId: string;
  attachmentIds: string[];
  attachments: TurnAttachment[];
}): Promise<{
  text: string;
  citations: Array<{
    sourceId: string;
    title: string;
    location: Record<string, unknown>;
  }>;
}> {
  const requested = [...new Set(input.attachmentIds)];
  if (requested.length === 0) return { text: "", citations: [] };

  const allowed = new Map(input.attachments.map((a) => [a.id, a]));
  const imageOnly = requested.every((id) => {
    const att = allowed.get(id);
    return att?.contextKind === "native_image" && att?.contextState === "ready";
  });

  if (imageOnly) {
    return {
      text: "[Gambar lampiran sudah menjadi bagian dari percakapan ini. Tidak ada teks tambahan yang perlu dibaca.]",
      citations: requested.map((id) => {
        const att = allowed.get(id)!;
        return {
          sourceId: id,
          title: att.displayName,
          location: {},
        };
      }),
    };
  }

  return readTurnAttachmentArtifacts({
    conversationId: input.conversationId,
    attachmentIds: requested,
    attachments: input.attachments,
  });
}
