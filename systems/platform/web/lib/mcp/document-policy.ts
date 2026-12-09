import type { DocumentRequirement, OperationDocumentPolicy } from "@/lib/agents/types";

const MAX_BYTES_PER_FILE = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_FILES = 10;

const KNOWN_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

const VALID_UPLOAD_MODES = new Set(["direct", "upload_intent", "opaque_reference"]);

export type DocumentPolicyValidationResult = {
  valid: boolean;
  errors: string[];
};

export function validateDocumentPolicyDocument(
  req: DocumentRequirement,
): DocumentPolicyValidationResult {
  const errors: string[] = [];

  if (!req.fieldKey || req.fieldKey.trim().length === 0) {
    errors.push("fieldKey harus diisi.");
  }
  if (req.minFiles < 0) {
    errors.push("minFiles tidak boleh negatif.");
  }
  if (req.maxFiles < 0) {
    errors.push("maxFiles tidak boleh negatif.");
  }
  if (req.maxBytesPerFile < 0) {
    errors.push("maxBytesPerFile tidak boleh negatif.");
  }
  if (req.maxTotalBytes < 0) {
    errors.push("maxTotalBytes tidak boleh negatif.");
  }
  if (req.minFiles > req.maxFiles) {
    errors.push("minFiles tidak boleh lebih besar dari maxFiles.");
  }
  if (req.maxFiles > MAX_FILES) {
    errors.push(`maxFiles tidak boleh lebih dari ${String(MAX_FILES)}.`);
  }
  if (req.maxBytesPerFile > MAX_BYTES_PER_FILE) {
    errors.push(
      `maxBytesPerFile tidak boleh lebih dari ${String(MAX_BYTES_PER_FILE / (1024 * 1024))}MiB.`,
    );
  }
  if (req.maxTotalBytes > MAX_TOTAL_BYTES) {
    errors.push(
      `maxTotalBytes tidak boleh lebih dari ${String(MAX_TOTAL_BYTES / (1024 * 1024))}MiB.`,
    );
  }
  if (!VALID_UPLOAD_MODES.has(req.uploadMode)) {
    errors.push(`uploadMode harus salah satu dari: ${[...VALID_UPLOAD_MODES].join(", ")}.`);
  }
  for (const mime of req.allowedMimeTypes) {
    if (!KNOWN_MIME_TYPES.has(mime)) {
      errors.push(`Tipe MIME tidak dikenal: ${mime}.`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateDocumentPolicy(
  policy: OperationDocumentPolicy,
): DocumentPolicyValidationResult {
  const errors: string[] = [];

  if (!policy.operation || policy.operation.trim().length === 0) {
    errors.push("Operation harus diisi.");
  }

  const seenKeys = new Set<string>();
  for (const field of policy.documentFields) {
    if (seenKeys.has(field.fieldKey)) {
      errors.push(`Kunci field duplikat: ${field.fieldKey}.`);
    }
    seenKeys.add(field.fieldKey);

    const fieldResult = validateDocumentPolicyDocument(field);
    errors.push(...fieldResult.errors);
  }

  return { valid: errors.length === 0, errors };
}
