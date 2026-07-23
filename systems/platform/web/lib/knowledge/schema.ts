import { z } from "zod";

export const MAX_KNOWLEDGE_FILE_BYTES = 20 * 1024 * 1024;
const allowedExtensions = new Set(["pdf", "md", "markdown", "txt"]);
const allowedMime = new Set(["application/pdf", "text/markdown", "text/plain", "application/octet-stream", ""]);
const extensionMime: Record<string, "application/pdf" | "text/markdown" | "text/plain"> = {
  pdf: "application/pdf", md: "text/markdown", markdown: "text/markdown", txt: "text/plain",
};

export function validateKnowledgeFile(file: File): { ok: true } | { ok: false; error: string } {
  if (file.size > MAX_KNOWLEDGE_FILE_BYTES) return { ok: false, error: "Ukuran file maksimal 20 MB." };
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  if (!allowedExtensions.has(extension) || !allowedMime.has(file.type)) {
    return { ok: false, error: "Format file harus PDF, Markdown, atau TXT." };
  }
  return { ok: true };
}

export function normalizeKnowledgeMimeType(file: File) {
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  return file.type === "application/octet-stream" || file.type === ""
    ? extensionMime[extension] ?? file.type
    : file.type;
}

export const sourceTitle = z.string().trim().min(2).max(200);
export const textSourceSchema = z.object({ title: sourceTitle, text: z.string().trim().min(1).max(2_000_000) });
export const urlSourceSchema = z.object({
  title: sourceTitle,
  url: z.url().refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "URL harus HTTP atau HTTPS"),
});
export const sourceIdSchema = z.uuid();

export function sanitizePastedText(value: string) {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
