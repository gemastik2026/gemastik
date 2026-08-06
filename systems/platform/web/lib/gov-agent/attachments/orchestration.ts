import "server-only";

import type { AttachmentRepository } from "./repository";
import type { LiveGovAgent } from "../live-agent";
import type { AttachmentImageResult, TurnAttachment } from "./runtime";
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
  images?: AttachmentImageResult[];
}> {
  const requested = [...new Set(input.attachmentIds)];
  if (requested.length === 0) return { text: "", citations: [] };

  return readTurnAttachmentArtifacts({
    conversationId: input.conversationId,
    attachmentIds: requested,
    attachments: input.attachments,
  });
}
