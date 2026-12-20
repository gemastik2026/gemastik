import { unzipSync } from "fflate";
import { extname, posix } from "node:path";
import { PpidHttpError } from "../common/errors";

export type UploadedFile = {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
};

export type UploadPolicy = {
  extensions: ReadonlySet<string>;
  mimeByExtension: Readonly<Record<string, ReadonlySet<string>>>;
  maxBytes: number;
};

export type ValidatedUpload = {
  originalName: string;
  extension: string;
  mimeType: string;
  content: Buffer;
  size: number;
};

const OFFICE_MIME: Record<string, ReadonlySet<string>> = {
  ".pdf": new Set(["application/pdf"]),
  ".doc": new Set(["application/msword"]),
  ".docx": new Set(["application/vnd.openxmlformats-officedocument.wordprocessingml.document"]),
  ".xls": new Set(["application/vnd.ms-excel"]),
  ".xlsx": new Set(["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]),
};

const KTP_MIME: Readonly<Record<string, ReadonlySet<string>>> = {
  ".jpg": new Set(["image/jpeg"]),
  ".jpeg": new Set(["image/jpeg"]),
  ".png": new Set(["image/png"]),
  ".pdf": new Set(["application/pdf"]),
};

export const KTP_POLICY: UploadPolicy = {
  extensions: new Set(Object.keys(KTP_MIME)),
  mimeByExtension: KTP_MIME,
  maxBytes: 5 * 1024 * 1024,
};

export const TOR_POLICY: UploadPolicy = {
  extensions: new Set([".pdf", ".doc", ".docx"]),
  mimeByExtension: {
    ".pdf": requiredValue(OFFICE_MIME[".pdf"]),
    ".doc": requiredValue(OFFICE_MIME[".doc"]),
    ".docx": requiredValue(OFFICE_MIME[".docx"]),
  },
  maxBytes: 10 * 1024 * 1024,
};

export const RESULT_POLICY: UploadPolicy = {
  extensions: new Set(Object.keys(OFFICE_MIME)),
  mimeByExtension: OFFICE_MIME,
  maxBytes: 20 * 1024 * 1024,
};

const OBJECTION_MIME: Readonly<Record<string, ReadonlySet<string>>> = {
  ".pdf": requiredValue(OFFICE_MIME[".pdf"]),
  ".doc": requiredValue(OFFICE_MIME[".doc"]),
  ".docx": requiredValue(OFFICE_MIME[".docx"]),
  ".jpg": new Set(["image/jpeg"]),
  ".jpeg": new Set(["image/jpeg"]),
  ".png": new Set(["image/png"]),
};

export const OBJECTION_POLICY: UploadPolicy = {
  extensions: new Set(Object.keys(OBJECTION_MIME)),
  mimeByExtension: OBJECTION_MIME,
  maxBytes: 10 * 1024 * 1024,
};

export const OBJECTION_KTP_POLICY = KTP_POLICY;
export const OBJECTION_SUPPORTING_POLICY = TOR_POLICY;

function safeBasename(filename: string): string {
  const basename = posix
    .basename(filename.replaceAll("\\", "/"))
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 180);

  if (!basename || basename === "." || basename === "..") {
    throw new Error("Nama file tidak valid");
  }
  return basename;
}

function hasValidSignature(extension: string, content: Buffer): boolean {
  if (extension === ".pdf") return content.subarray(0, 5).toString() === "%PDF-";
  if (extension === ".jpg" || extension === ".jpeg") {
    return content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
  }
  if (extension === ".png") {
    return content
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (extension === ".doc" || extension === ".xls") {
    return content
      .subarray(0, 8)
      .equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  }
  if (extension === ".docx" || extension === ".xlsx") {
    if (content.subarray(0, 4).toString("binary") !== "PK\u0003\u0004") return false;
    try {
      const names = Object.keys(unzipSync(new Uint8Array(content)));
      if (!names.includes("[Content_Types].xml")) return false;
      const prefix = extension === ".docx" ? "word/" : "xl/";
      return names.some((name) => name.startsWith(prefix));
    } catch {
      return false;
    }
  }
  return false;
}

export function validateUpload(
  upload: UploadedFile | undefined,
  policy: UploadPolicy,
  label: string,
): ValidatedUpload {
  if (!upload?.originalname) {
    throw new PpidHttpError(422, `Berkas ${label} wajib memiliki nama file`);
  }

  let originalName: string;
  try {
    originalName = safeBasename(upload.originalname);
  } catch {
    throw new PpidHttpError(422, "Nama file tidak valid");
  }

  const extension = extname(originalName).toLowerCase();
  if (!policy.extensions.has(extension)) {
    throw new PpidHttpError(422, `Format berkas ${label} tidak didukung`);
  }

  const mimeType = (upload.mimetype.split(";", 1)[0] ?? "").trim().toLowerCase();
  const allowedMimeTypes = policy.mimeByExtension[extension] as ReadonlySet<string> | undefined;
  if (!allowedMimeTypes?.has(mimeType)) {
    throw new PpidHttpError(422, `Tipe MIME berkas ${label} tidak sesuai`);
  }

  if (upload.size > policy.maxBytes) {
    throw new PpidHttpError(413, `Ukuran berkas ${label} melebihi batas`);
  }

  if (!upload.buffer.length || !hasValidSignature(extension, upload.buffer)) {
    throw new PpidHttpError(422, `Isi berkas ${label} tidak valid`);
  }

  return {
    originalName,
    extension,
    mimeType,
    content: upload.buffer,
    size: upload.buffer.length,
  };
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
