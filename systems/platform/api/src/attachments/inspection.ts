import { Buffer } from "node:buffer";

export const MAX_ATTACHMENT_FILE_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 10_000;

export class AttachmentInspectionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AttachmentInspectionError";
  }
}

export type InspectionResult = {
  detectedMime: string;
  warnings: string[];
};

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  return magic.every((value, index) => bytes[index] === value);
}

function detectMime(bytes: Uint8Array, declaredMime?: string): string {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (startsWith(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.length >= 12) {
    const riff = new TextDecoder().decode(bytes.slice(0, 4));
    const webp = new TextDecoder().decode(bytes.slice(8, 12));
    if (riff === "RIFF" && webp === "WEBP") return "image/webp";
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return detectOfficeFromZip(bytes);
  return detectTextMime(bytes, declaredMime);
}

function detectOfficeFromZip(bytes: Uint8Array): string {
  const text = Buffer.from(bytes).toString("latin1");
  if (!text.includes("[Content_Types].xml")) return "application/zip";
  if (text.includes("word/document.xml")) return DOCX_MIME;
  if (text.includes("xl/workbook.xml")) return XLSX_MIME;
  if (text.includes("ppt/presentation.xml")) return PPTX_MIME;
  return "application/zip";
}

function validateTextEncoding(bytes: Uint8Array): void {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AttachmentInspectionError(
      "INVALID_TEXT_ENCODING",
      "File contains invalid UTF-8 byte sequences",
    );
  }
}

function detectTextMime(bytes: Uint8Array, declaredMime?: string): string {
  validateTextEncoding(bytes);
  const text = new TextDecoder("utf-8").decode(bytes.slice(0, Math.min(bytes.length, 4096)));
  if (/^\s*<!DOCTYPE\s+html/i.test(text) || /^\s*<html[\s>]/i.test(text)) {
    return "text/html";
  }
  if (
    declaredMime === "text/csv" ||
    declaredMime === "application/csv" ||
    declaredMime === "application/vnd.ms-excel"
  ) {
    return "text/csv";
  }
  if (/^\s*#{1,6}\s/.test(text)) return "text/markdown";
  return "text/plain";
}

function validatePdf(bytes: Uint8Array): void {
  const tail = new TextDecoder().decode(bytes.slice(Math.max(0, bytes.length - 200)));
  if (!tail.includes("%%EOF")) {
    throw new AttachmentInspectionError("CORRUPT_FILE", "PDF is missing %%EOF marker");
  }
}

function validateImage(bytes: Uint8Array, mime: string): void {
  if (mime === "image/png" && bytes.length >= 24) {
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.readUInt32BE(16);
    const height = view.readUInt32BE(20);
    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      throw new AttachmentInspectionError(
        "IMAGE_LIMIT_EXCEEDED",
        `PNG dimensions ${String(width)}x${String(height)} exceed limit`,
      );
    }
  }
}

function safeMimeMatch(declared: string, detected: string): boolean {
  if (declared === "application/octet-stream") return true;
  if (declared === detected) return true;
  if (
    detected === "text/csv" &&
    (declared === "application/csv" || declared === "application/vnd.ms-excel")
  ) {
    return true;
  }
  if (detected.startsWith("text/") && declared.startsWith("text/")) return true;
  return false;
}

export function inspectAttachment(bytes: Uint8Array, declaredMime: string): InspectionResult {
  if (bytes.byteLength > MAX_ATTACHMENT_FILE_BYTES) {
    throw new AttachmentInspectionError("FILE_TOO_LARGE", "File exceeds maximum size");
  }
  if (bytes.byteLength === 0) {
    throw new AttachmentInspectionError("EMPTY_FILE", "File is empty");
  }
  const detectedMime = detectMime(bytes, declaredMime);
  if (!safeMimeMatch(declaredMime, detectedMime)) {
    throw new AttachmentInspectionError(
      "MIME_MISMATCH",
      `Declared ${declaredMime} does not match detected ${detectedMime}`,
    );
  }
  if (detectedMime === "application/pdf") validatePdf(bytes);
  if (detectedMime.startsWith("image/")) validateImage(bytes, detectedMime);
  return { detectedMime, warnings: [] };
}
