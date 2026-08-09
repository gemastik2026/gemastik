import "server-only";

import type { Citation } from "@/lib/gov-agent/contracts";
import type { AttachmentRepository } from "./repository";
import type { LiveGovAgent } from "../live-agent";
import type { AttachmentImageResult, TurnAttachment } from "./runtime";
import { validateAttachmentAssignments, type AttachmentAssignment, type ValidatedAttachmentAssignment } from "./policy";
import { readTurnAttachmentArtifacts } from "./runtime";

function resolveAttachmentOperation(
  live: LiveGovAgent,
  operation: string,
): string {
  const exactTool = live.tools.find((tool) =>
    tool.available && tool.mutation && tool.runtimeName === operation,
  );
  if (exactTool) return exactTool.runtimeName;

  const candidates = new Set(
    live.tools
      .filter((tool) => tool.available && tool.mutation)
      .filter((tool) =>
        tool.name === operation
        || tool.runtimeName.endsWith(`/${operation}`)
        || tool.runtimeName.split("/").at(-1) === operation,
      )
      .map((tool) => tool.runtimeName),
  );
  if (candidates.size === 1) return [...candidates][0]!;

  const policyCandidates = new Set(
    live.documentPolicies
      .filter((policy) =>
        policy.operation === operation
        || policy.operation.endsWith(`/${operation}`)
        || policy.operation.split("/").at(-1) === operation,
      )
      .map((policy) => policy.operation),
  );
  if (policyCandidates.size === 1) return [...policyCandidates][0]!;

  return operation;
}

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
  const operation = resolveAttachmentOperation(input.live, input.operation);
  const validation = validateAttachmentAssignments({
    operation,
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
    operation,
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
  citations: Citation[];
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
