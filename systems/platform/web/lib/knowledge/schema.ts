import { z } from "zod";
import { adapterMediaTypeSchema, type AdapterMediaType } from "@/lib/lightrag/contracts";

const MAX_KNOWLEDGE_FILES = 20;
export const MAX_KNOWLEDGE_FILE_BYTES = 100 * 1024 * 1024;
const MAX_KNOWLEDGE_BATCH_BYTES = 100 * 1024 * 1024;

export const KNOWLEDGE_UPLOAD_ACCEPT =
  ".pdf,.txt,.md,.markdown,.html,.htm,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx";

const extensionMime: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  html: "text/html",
  htm: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const approvedExtensions = new Set(Object.keys(extensionMime));

export function validateKnowledgeFile(file: File): { ok: true } | { ok: false; error: string } {
  if (file.size > MAX_KNOWLEDGE_FILE_BYTES) {
    return { ok: false, error: "Ukuran file maksimal 100 MiB." };
  }
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  if (!approvedExtensions.has(extension)) {
    return { ok: false, error: `Format .${extension} tidak didukung.` };
  }
  const genericMime = extensionMime[extension];
  if (
    file.type &&
    file.type !== "application/octet-stream" &&
    file.type !== "" &&
    file.type !== genericMime
  ) {
    return { ok: false, error: "Tipe MIME tidak sesuai dengan ekstensi file." };
  }
  return { ok: true };
}

export function validateKnowledgeBatch(files: File[]):
  | { ok: true }
  | {
      ok: false;
      error: string;
      errors?: Array<{ name: string; error: string }> | undefined;
    } {
  if (files.length === 0) return { ok: false, error: "Pilih minimal 1 file." };
  if (files.length > MAX_KNOWLEDGE_FILES) {
    return {
      ok: false,
      error: `Maksimal ${String(MAX_KNOWLEDGE_FILES)} file per batch.`,
    };
  }
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes > MAX_KNOWLEDGE_BATCH_BYTES) {
    return { ok: false, error: "Total ukuran file maksimal 100 MB per batch." };
  }
  const errors: Array<{ name: string; error: string }> = [];
  for (const file of files) {
    const result = validateKnowledgeFile(file);
    if (!result.ok) errors.push({ name: file.name, error: result.error });
  }
  if (errors.length > 0) {
    return {
      ok: false,
      error: `${String(errors.length)} file tidak valid.`,
      errors,
    };
  }
  return { ok: true };
}

export function normalizeKnowledgeMediaType(value: string): AdapterMediaType {
  const normalized = requiredValue(value.split(";", 1)[0]).trim().toLowerCase();
  return adapterMediaTypeSchema.parse(normalized);
}

export function normalizeKnowledgeMimeType(file: File): AdapterMediaType {
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  const mediaType =
    file.type === "application/octet-stream" || file.type === ""
      ? (extensionMime[extension] ?? file.type)
      : file.type;
  return normalizeKnowledgeMediaType(mediaType);
}

const sourceTitle = z.string().trim().min(2).max(200);
export const textSourceSchema = z.object({
  title: sourceTitle,
  text: z.string().trim().min(1).max(2_000_000),
});

export const urlSourceSchema = z.object({
  title: sourceTitle,
  url: z
    .url()
    .refine(
      (value) => ["http:", "https:"].includes(new URL(value).protocol),
      "URL harus HTTP atau HTTPS",
    ),
});

export const sourceIdSchema = z.uuid();

export const MAX_KNOWLEDGE_MARKDOWN_BYTES = 20 * 1024 * 1024;

export function normalizeKnowledgeMarkdown(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

export function knowledgeMarkdownBytes(value: string): Uint8Array {
  return new TextEncoder().encode(normalizeKnowledgeMarkdown(value));
}

export const knowledgeEditSchema = z.object({
  title: sourceTitle,
  markdown: z
    .string()
    .transform(normalizeKnowledgeMarkdown)
    .superRefine((value, context) => {
      if (value.trim().length === 0) {
        context.addIssue({
          code: "custom",
          message: "Markdown tidak boleh kosong.",
        });
      }
      if (new TextEncoder().encode(value).byteLength > MAX_KNOWLEDGE_MARKDOWN_BYTES) {
        context.addIssue({
          code: "custom",
          message: "Markdown maksimal 20 MiB.",
        });
      }
    }),
});

export function sanitizePastedText(value: string) {
  let current = value;
  let previous: string;
  do {
    previous = current;
    current = current.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, "");
  } while (current !== previous);
  do {
    previous = current;
    current = current.replace(/<[^>]+>/g, " ");
  } while (current !== previous);
  return current.replace(/</g, " ").replace(/\s+/g, " ").trim();
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
