import "server-only";
import { Buffer } from "node:buffer";
import { MAX_ATTACHMENT_FILE_BYTES } from "./limits";

export const MAX_IMAGE_DIMENSION = 10_000;
const MAX_ZIP_ENTRIES = 2_000;
const MAX_SINGLE_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 100;

export type InspectionResult = {
  detectedMime: string;
  safe: boolean;
  warnings: string[];
};

export class AttachmentInspectionError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "AttachmentInspectionError";
  }
}

const MACRO_NAMES = /vba|macro|activex/i;
const PK_SIG: number[] = [0x50, 0x4b, 0x03, 0x04];

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export function inspectAttachment(bytes: Uint8Array, declaredMime: string): InspectionResult {
  if (bytes.byteLength > MAX_ATTACHMENT_FILE_BYTES) {
    throw new AttachmentInspectionError("FILE_TOO_LARGE", "File exceeds maximum size");
  }

  const detectedMime = detectMime(bytes);

  if (!safeMimeMatch(declaredMime, detectedMime)) {
    throw new AttachmentInspectionError(
      "MIME_MISMATCH",
      `Declared ${declaredMime} does not match detected ${detectedMime}`,
    );
  }

  const warnings: string[] = [];

  if (detectedMime === "application/pdf") {
    validatePdf(bytes);
  }

  if (detectedMime.startsWith("image/")) {
    validateImage(bytes, detectedMime);
  }

  if (detectedMime.startsWith("text/") || detectedMime === "text/markdown") {
    validateTextEncoding(bytes);
  }

  if (detectedMime === DOCX_MIME || detectedMime === XLSX_MIME || detectedMime === PPTX_MIME) {
    scanZip(bytes);
  }

  return { detectedMime, safe: warnings.length === 0, warnings };
}

function detectMime(bytes: Uint8Array): string {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf";
  }
  if (startsWith(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) {
    return "image/png";
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    if (hasJpegEoi(bytes)) {
      return "image/jpeg";
    }
    return "image/jpeg";
  }
  if (bytes.length >= 12) {
    const riff = new TextDecoder().decode(bytes.slice(0, 4));
    const webp = new TextDecoder().decode(bytes.slice(8, 12));
    if (riff === "RIFF" && webp === "WEBP") {
      return "image/webp";
    }
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return "image/gif";
  }
  if (startsWith(bytes, [0x42, 0x4d])) {
    return "image/bmp";
  }
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) {
    return "image/tiff";
  }
  if (startsWith(bytes, PK_SIG)) {
    return detectOfficeFromZip(bytes);
  }
  return detectTextMime(bytes);
}

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

function hasJpegEoi(bytes: Uint8Array): boolean {
  for (let i = bytes.length - 2; i >= 2; i--) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) return true;
  }
  return false;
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

function validatePdf(bytes: Uint8Array): void {
  const tail = bytes.slice(Math.max(0, bytes.length - 200));
  const eof = new TextDecoder().decode(tail);
  if (!eof.includes("%%EOF")) {
    throw new AttachmentInspectionError("CORRUPT_FILE", "PDF is missing %%EOF marker");
  }
}

function validateImage(bytes: Uint8Array, detectedMime: string): void {
  if (detectedMime === "image/png") {
    const dims = parsePngDimensions(bytes);
    if (dims && (dims.width > MAX_IMAGE_DIMENSION || dims.height > MAX_IMAGE_DIMENSION)) {
      throw new AttachmentInspectionError(
        "IMAGE_LIMIT_EXCEEDED",
        `PNG dimensions ${String(dims.width)}x${String(dims.height)} exceed limit`,
      );
    }
  }
  if (detectedMime === "image/jpeg") {
    const dims = parseJpegDimensions(bytes);
    if (dims && (dims.width > MAX_IMAGE_DIMENSION || dims.height > MAX_IMAGE_DIMENSION)) {
      throw new AttachmentInspectionError(
        "IMAGE_LIMIT_EXCEEDED",
        `JPEG dimensions ${String(dims.width)}x${String(dims.height)} exceed limit`,
      );
    }
  }
  if (detectedMime === "image/webp") {
    const dims = parseWebpDimensions(bytes);
    if (dims && (dims.width > MAX_IMAGE_DIMENSION || dims.height > MAX_IMAGE_DIMENSION)) {
      throw new AttachmentInspectionError(
        "IMAGE_LIMIT_EXCEEDED",
        `WebP dimensions ${String(dims.width)}x${String(dims.height)} exceed limit`,
      );
    }
  }
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 33) return null;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xd9) break;
    if (marker === 0x00 || marker === 0xff || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > bytes.length) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2) break;

    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (offset + 9 <= bytes.length) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
        return { width, height };
      }
      break;
    }

    offset += 2 + length;
  }
  return null;
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30) return null;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fourCc = new TextDecoder().decode(bytes.slice(12, 16));

  if (fourCc === "VP8 " && bytes.length >= 30) {
    const w = buf.readUInt16LE(26) & 0x3fff;
    const h = buf.readUInt16LE(28) & 0x3fff;
    return { width: w, height: h };
  }

  if (fourCc === "VP8L" && bytes.length >= 25) {
    const bits = buf.readUInt32LE(21);
    const w = (bits & 0x3fff) + 1;
    const h = ((bits >> 14) & 0x3fff) + 1;
    return { width: w, height: h };
  }

  return null;
}

function detectOfficeFromZip(bytes: Uint8Array): string {
  const entries = scanZipEntries(bytes);
  if (entries.length === 0) return "application/zip";

  let hasContentTypes = false;
  let hasDoc = false;
  let hasXl = false;
  let hasPpt = false;

  for (const entry of entries) {
    if (entry.name === "[Content_Types].xml") hasContentTypes = true;
    if (/^word\/document\.xml$/.test(entry.name)) hasDoc = true;
    if (/^xl\/workbook\.xml$/.test(entry.name)) hasXl = true;
    if (/^ppt\/presentation\.xml$/.test(entry.name)) hasPpt = true;
  }

  if (!hasContentTypes) return "application/zip";
  if (hasDoc) return DOCX_MIME;
  if (hasXl) return XLSX_MIME;
  if (hasPpt) return PPTX_MIME;
  return "application/zip";
}

type ZipEntryInfo = {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
};

function scanZipEntries(bytes: Uint8Array): ZipEntryInfo[] {
  const centralDirectoryEntries = scanCentralDirectoryEntries(bytes);
  if (centralDirectoryEntries !== null) return centralDirectoryEntries;

  return scanLocalFileHeaders(bytes);
}

function scanCentralDirectoryEntries(bytes: Uint8Array): ZipEntryInfo[] | null {
  if (bytes.length < 22) return null;

  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimumOffset = Math.max(0, bytes.length - (22 + 0xffff));
  let endOfCentralDirectoryOffset = -1;

  for (let offset = bytes.length - 22; offset >= minimumOffset; offset--) {
    if (buf.readUInt32LE(offset) === 0x06054b50) {
      endOfCentralDirectoryOffset = offset;
      break;
    }
  }

  if (endOfCentralDirectoryOffset < 0) return null;

  const entryCount = buf.readUInt16LE(endOfCentralDirectoryOffset + 10);
  const centralDirectorySize = buf.readUInt32LE(endOfCentralDirectoryOffset + 12);
  const centralDirectoryOffset = buf.readUInt32LE(endOfCentralDirectoryOffset + 16);

  if (
    centralDirectoryOffset > bytes.length ||
    centralDirectorySize > bytes.length - centralDirectoryOffset ||
    centralDirectoryOffset + centralDirectorySize > endOfCentralDirectoryOffset
  ) {
    return [];
  }

  const entries: ZipEntryInfo[] = [];
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index++) {
    if (offset + 46 > bytes.length || offset + 46 > centralDirectoryOffset + centralDirectorySize) {
      return [];
    }
    if (buf.readUInt32LE(offset) !== 0x02014b50) return [];

    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const filenameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const recordLength = 46 + filenameLength + extraLength + commentLength;

    if (recordLength > bytes.length - offset) return [];

    const nameBytes = bytes.slice(nameStart, nameStart + filenameLength);
    entries.push({
      name: decodeZipName(nameBytes),
      compressedSize,
      uncompressedSize,
    });
    offset += recordLength;
  }

  if (offset !== centralDirectoryOffset + centralDirectorySize) return [];
  return entries;
}

function scanLocalFileHeaders(bytes: Uint8Array): ZipEntryInfo[] {
  const entries: ZipEntryInfo[] = [];
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  while (offset + 30 <= bytes.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;

    const flags = buf.readUInt16LE(offset + 6);
    const compressedSize = buf.readUInt32LE(offset + 18);
    const uncompressedSize = buf.readUInt32LE(offset + 22);
    const filenameLength = buf.readUInt16LE(offset + 26);
    const extraLength = buf.readUInt16LE(offset + 28);

    const nameStart = offset + 30;
    const nameEnd = nameStart + filenameLength;
    if (nameEnd > bytes.length) break;

    const nameBytes = bytes.slice(nameStart, nameEnd);
    entries.push({
      name: decodeZipName(nameBytes),
      compressedSize,
      uncompressedSize,
    });

    const dataStart = nameEnd + extraLength;
    if (dataStart > bytes.length) break;
    const dataSize = (flags & 0x08) !== 0 ? 0 : compressedSize;
    if (dataSize > bytes.length - dataStart) break;
    offset = dataStart + dataSize;

    if (compressedSize === 0 && (flags & 0x08) === 0) break;
  }

  return entries;
}

function decodeZipName(nameBytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(nameBytes);
  } catch {
    return new TextDecoder("latin1").decode(nameBytes);
  }
}

function scanZip(bytes: Uint8Array): void {
  const entries = scanZipEntries(bytes);

  if (entries.length === 0) {
    throw new AttachmentInspectionError("CORRUPT_FILE", "ZIP archive is empty or corrupt");
  }

  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new AttachmentInspectionError("ARCHIVE_LIMIT_EXCEEDED", "Too many entries in archive");
  }

  let totalSize = 0;

  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, "/");

    if (name.startsWith("/") || name.includes("..")) {
      throw new AttachmentInspectionError(
        "UNSAFE_OFFICE_ARCHIVE",
        `Traversal path in archive: ${entry.name}`,
      );
    }

    if (MACRO_NAMES.test(name)) {
      throw new AttachmentInspectionError(
        "UNSAFE_OFFICE_ARCHIVE",
        `Macro content in archive: ${entry.name}`,
      );
    }

    if (entry.uncompressedSize > MAX_SINGLE_ENTRY_BYTES) {
      throw new AttachmentInspectionError(
        "ARCHIVE_LIMIT_EXCEEDED",
        `Entry exceeds max size: ${entry.name}`,
      );
    }

    if (entry.compressedSize > 0 && entry.uncompressedSize > 0) {
      const ratio = entry.uncompressedSize / entry.compressedSize;
      if (ratio > MAX_COMPRESSION_RATIO) {
        throw new AttachmentInspectionError(
          "ARCHIVE_LIMIT_EXCEEDED",
          `Decompression bomb detected: ${entry.name}`,
        );
      }
    }

    totalSize += entry.uncompressedSize;
  }

  if (totalSize > MAX_TOTAL_BYTES) {
    throw new AttachmentInspectionError(
      "ARCHIVE_LIMIT_EXCEEDED",
      "Total uncompressed size exceeds limit",
    );
  }
}

function safeMimeMatch(declared: string, detected: string): boolean {
  if (declared === "application/octet-stream") return true;
  if (declared === detected) return true;
  if (detected.startsWith("text/") && declared.startsWith("text/")) return true;
  return false;
}

function detectTextMime(bytes: Uint8Array): string {
  validateTextEncoding(bytes);

  const text = new TextDecoder("utf-8").decode(bytes.slice(0, Math.min(bytes.length, 4096)));

  if (/^\s*<!DOCTYPE\s+html/i.test(text) || /^\s*<html[\s>]/i.test(text)) {
    return "text/html";
  }

  if (/^\s*#{1,6}\s/.test(text)) {
    return "text/markdown";
  }

  return "text/plain";
}
