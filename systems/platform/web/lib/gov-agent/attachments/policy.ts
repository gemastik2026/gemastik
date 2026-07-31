import "server-only";

import type { LiveGovAgent } from "../live-agent";
import type { TurnAttachment } from "./runtime";
import type { DocumentRequirement } from "@/lib/agents/types";

export type AttachmentAssignment = {
  attachmentId: string;
  fieldKey: string;
};

export type ValidatedAttachmentAssignment = AttachmentAssignment & {
  displayName: string;
  detectedMime: string;
  byteSize: number;
  checksum: string;
  uploadMode: "direct" | "upload_intent" | "opaque_reference";
  adapterPolicyRef: string | null;
};

export type PolicyError = {
  code: string;
  message: string;
  attachmentId?: string;
  fieldKey?: string;
};

export type ValidateAssignmentsResult =
  | { status: "valid"; assignments: ValidatedAttachmentAssignment[] }
  | { status: "ambiguous"; choices: Array<{ attachmentId: string; fieldKeys: string[] }> }
  | { status: "invalid"; errors: PolicyError[] };

function attachmentById(
  attachments: TurnAttachment[],
  id: string,
): TurnAttachment | undefined {
  return attachments.find((a) => a.id === id);
}

function fieldsForOperation(
  live: LiveGovAgent,
  operation: string,
): DocumentRequirement[] | null {
  const policy = live.documentPolicies.find(
    (p) => p.operation === operation,
  );
  if (!policy) return null;
  return policy.documentFields;
}

function matchingMimeTypes(
  field: DocumentRequirement,
  mime: string,
): boolean {
  return field.allowedMimeTypes
    .map((m) => m.toLowerCase())
    .includes(mime.toLowerCase());
}

function countByField(
  assignments: AttachmentAssignment[],
  fieldKey: string,
): number {
  return assignments.filter((a) => a.fieldKey === fieldKey).length;
}

export function validateAttachmentAssignments(input: {
  operation: string;
  assignments: AttachmentAssignment[];
  attachments: TurnAttachment[];
  live: LiveGovAgent;
}): ValidateAssignmentsResult {
  const errors: PolicyError[] = [];

  if (input.assignments.length === 0) {
    return { status: "invalid", errors: [{ code: "NO_ASSIGNMENTS", message: "No attachment assignments provided" }] };
  }

  if (input.assignments.length > 10) {
    return { status: "invalid", errors: [{ code: "TOO_MANY_ASSIGNMENTS", message: "At most 10 assignments allowed" }] };
  }

  const fields = fieldsForOperation(input.live, input.operation);
  if (!fields) {
    return {
      status: "invalid",
      errors: [{
        code: "UNKNOWN_OPERATION",
        message: `Operation "${input.operation}" is not available`,
      }],
    };
  }

  const duplicates = input.assignments
    .map((a) => `${a.attachmentId}:${a.fieldKey}`)
    .filter((key, i, arr) => arr.indexOf(key) !== i);
  if (duplicates.length > 0) {
    errors.push({ code: "DUPLICATE_ASSIGNMENT", message: "Duplicate attachment-field assignment" });
  }

  const fieldKeys = new Map(fields.map((f) => [f.fieldKey, f]));
  const assignedIds = [...new Set(input.assignments.map((a) => a.attachmentId))];
  const attachmentMap = new Map<string, TurnAttachment>();
  for (const id of assignedIds) {
    const attachment = attachmentById(input.attachments, id);
    if (!attachment) {
      errors.push({
        code: "ATTACHMENT_NOT_FOUND",
        message: `Attachment ${id} not found in this conversation`,
        attachmentId: id,
      });
      continue;
    }
    if (!attachment.transportReady) {
      errors.push({
        code: "ATTACHMENT_NOT_READY",
        message: `Attachment ${id} is not transport-ready`,
        attachmentId: id,
      });
      continue;
    }
    attachmentMap.set(id, attachment);
  }

  const matchingFields = new Map<string, DocumentRequirement[]>();
  for (const [id, attachment] of attachmentMap) {
    const mime = attachment.detectedMime.toLowerCase();
    const matches: DocumentRequirement[] = [];
    for (const [, field] of fieldKeys) {
      if (matchingMimeTypes(field, mime)) {
        matches.push(field);
      }
    }
    if (matches.length === 0) {
      errors.push({
        code: "MIME_NOT_ALLOWED",
        message: `MIME type "${mime}" is not allowed for any field in operation "${input.operation}"`,
        attachmentId: id,
      });
    }
    matchingFields.set(id, matches);
  }

  if (errors.length > 0) {
    return { status: "invalid", errors };
  }

  const ambiguous: Array<{ attachmentId: string; fieldKeys: string[] }> = [];
  for (const [id, matches] of matchingFields) {
    if (matches.length > 1) {
      const explicitField = input.assignments.find((a) => a.attachmentId === id);
      if (!explicitField || !fieldKeys.has(explicitField.fieldKey)) {
        ambiguous.push({
          attachmentId: id,
          fieldKeys: matches.map((f) => f.fieldKey),
        });
      }
    }
  }

  if (ambiguous.length > 0) {
    return { status: "ambiguous", choices: ambiguous };
  }

  const validated: ValidatedAttachmentAssignment[] = [];
  for (const assignment of input.assignments) {
    const attachment = attachmentMap.get(assignment.attachmentId);
    if (!attachment) continue; 
    const matches = matchingFields.get(assignment.attachmentId) ?? [];
    const fieldDef =
      fieldKeys.get(assignment.fieldKey) ??
      matches.find((f) => f.fieldKey === assignment.fieldKey);
    if (!fieldDef) {
      errors.push({
        code: "UNKNOWN_FIELD",
        message: `Field "${assignment.fieldKey}" is not valid for operation "${input.operation}"`,
        fieldKey: assignment.fieldKey,
        attachmentId: assignment.attachmentId,
      });
      continue;
    }
    if (!matchingMimeTypes(fieldDef, attachment.detectedMime)) {
      errors.push({
        code: "MIME_MISMATCH",
        message: `MIME "${attachment.detectedMime}" does not match field "${fieldDef.fieldKey}" requirements`,
        attachmentId: assignment.attachmentId,
        fieldKey: assignment.fieldKey,
      });
      continue;
    }
    const perFieldCount = countByField(input.assignments, fieldDef.fieldKey);
    if (perFieldCount > fieldDef.maxFiles) {
      errors.push({
        code: "FIELD_FILE_LIMIT_EXCEEDED",
        message: `Field "${fieldDef.fieldKey}" accepts at most ${fieldDef.maxFiles} file(s)`,
        fieldKey: fieldDef.fieldKey,
      });
      continue;
    }
    const totalBytesPerField = input.assignments
      .filter((a) => a.fieldKey === fieldDef.fieldKey)
      .reduce((sum, a) => {
        const att = attachmentMap.get(a.attachmentId);
        return sum + (att?.byteSize ?? 0);
      }, 0);
    if (totalBytesPerField > fieldDef.maxTotalBytes) {
      errors.push({
        code: "FIELD_SIZE_LIMIT_EXCEEDED",
        message: `Total size for field "${fieldDef.fieldKey}" exceeds ${fieldDef.maxTotalBytes} bytes`,
        fieldKey: fieldDef.fieldKey,
      });
      continue;
    }
    if (attachment.byteSize > fieldDef.maxBytesPerFile) {
      errors.push({
        code: "FILE_SIZE_EXCEEDED",
        message: `File exceeds ${fieldDef.maxBytesPerFile} bytes for field "${fieldDef.fieldKey}"`,
        attachmentId: assignment.attachmentId,
        fieldKey: fieldDef.fieldKey,
      });
      continue;
    }

    validated.push({
      attachmentId: assignment.attachmentId,
      fieldKey: assignment.fieldKey,
      displayName: attachment.displayName,
      detectedMime: attachment.detectedMime,
      byteSize: attachment.byteSize,
      checksum: attachment.checksum,
      uploadMode: fieldDef.uploadMode,
      adapterPolicyRef: fieldDef.adapterPolicyRef,
    });
  }

  if (errors.length > 0) {
    return { status: "invalid", errors };
  }

  return { status: "valid", assignments: validated };
}
