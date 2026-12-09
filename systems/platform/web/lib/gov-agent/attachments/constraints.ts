import type { AdapterMediaType } from "@/lib/lightrag/contracts";
import type { DocumentRequirement } from "@/lib/agents/types";

export type AttachmentEligibility = {
  fieldKey: string;
  eligible: boolean;
  reasons: string[];
  fileCount: number;
  totalBytes: number;
};

export type EffectiveDocumentConstraint = {
  fieldKey: string;
  required: boolean;
  minFiles: number;
  maxFiles: number;
  allowedMimeTypes: AdapterMediaType[];
  maxBytesPerFile: number;
  maxTotalBytes: number;
  uploadMode: DocumentRequirement["uploadMode"];
  adapterPolicyRef: string | null;
};

const PLATFORM_MAX_BYTES_PER_FILE = 20 * 1024 * 1024;
const PLATFORM_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const PLATFORM_MAX_FILES = 10;

const ADAPTER_MEDIA_TYPES = new Set<string>([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

export function buildEffectiveConstraint(req: DocumentRequirement): EffectiveDocumentConstraint {
  const allowedMimeTypes = req.allowedMimeTypes.filter((m): m is AdapterMediaType =>
    ADAPTER_MEDIA_TYPES.has(m),
  );

  return {
    fieldKey: req.fieldKey,
    required: req.required,
    minFiles: req.minFiles,
    maxFiles: Math.min(req.maxFiles, PLATFORM_MAX_FILES),
    allowedMimeTypes,
    maxBytesPerFile: Math.min(req.maxBytesPerFile, PLATFORM_MAX_BYTES_PER_FILE),
    maxTotalBytes: Math.min(req.maxTotalBytes, PLATFORM_MAX_TOTAL_BYTES),
    uploadMode: req.uploadMode,
    adapterPolicyRef: req.adapterPolicyRef,
  };
}

export function evaluateAttachmentEligibility(
  files: Array<{ mime: string; byteSize: number }>,
  constraint: EffectiveDocumentConstraint,
): AttachmentEligibility {
  const reasons: string[] = [];

  if (files.length < constraint.minFiles) {
    reasons.push(
      `Minimum ${String(constraint.minFiles)} file(s) required, got ${String(files.length)}`,
    );
  }
  if (files.length > constraint.maxFiles) {
    reasons.push(
      `Maximum ${String(constraint.maxFiles)} file(s) allowed, got ${String(files.length)}`,
    );
  }

  let totalBytes = 0;
  for (const file of files) {
    if (!constraint.allowedMimeTypes.includes(file.mime as AdapterMediaType)) {
      reasons.push(`MIME type ${file.mime} is not allowed`);
    }
    if (file.byteSize > constraint.maxBytesPerFile) {
      reasons.push(
        `File size ${String(file.byteSize)} exceeds maximum ${String(constraint.maxBytesPerFile)}`,
      );
    }
    totalBytes += file.byteSize;
  }

  if (totalBytes > constraint.maxTotalBytes) {
    reasons.push(
      `Total size ${String(totalBytes)} exceeds maximum ${String(constraint.maxTotalBytes)}`,
    );
  }

  return {
    fieldKey: constraint.fieldKey,
    eligible: reasons.length === 0,
    reasons,
    fileCount: files.length,
    totalBytes,
  };
}

export function projectEligibility(
  files: Array<{ mime: string; byteSize: number }>,
  constraint: EffectiveDocumentConstraint,
): AttachmentEligibility & { projected: true } {
  const base = evaluateAttachmentEligibility(files, constraint);
  return { ...base, projected: true };
}
