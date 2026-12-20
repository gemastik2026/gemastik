import "server-only";

import { apiServerRequestData } from "@/lib/api/parsed-request";
import { knowledgeUploadResultSchema } from "./api-schemas";
import type { KnowledgeAuthorizationContext } from "./context";
import type { KnowledgeBatchResult } from "./types";

export type KnowledgeUploadResult =
  | KnowledgeBatchResult
  | { sourceId: string; revisionId?: string | undefined; jobId: string; kind: "text" };

function knowledgeApiBasePath(context: KnowledgeAuthorizationContext): string {
  if (context.portal === "platform") return "/api/platform/knowledge";
  if (!context.contextInstitutionSlug) {
    throw new Error("Konteks workspace Knowledge tidak valid.");
  }
  return `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/knowledge`;
}

const uploadErrorMessages: Record<string, string> = {
  KNOWLEDGE_UPLOAD_EMPTY: "Pilih berkas atau isi teks sumber.",
  KNOWLEDGE_UPLOAD_AMBIGUOUS: "Pilih salah satu: berkas atau teks sumber.",
  KNOWLEDGE_BATCH_FILE_COUNT_INVALID: "Maksimal 20 file per batch.",
  KNOWLEDGE_BATCH_BYTES_INVALID: "Total ukuran file maksimal 100 MiB per batch.",
  KNOWLEDGE_FILE_INVALID: "Ada berkas yang tidak valid.",
  KNOWLEDGE_TITLE_INVALID: "Judul sumber harus 2-200 karakter.",
  KNOWLEDGE_TEXT_TOO_LARGE: "Teks sumber terlalu besar.",
  KNOWLEDGE_SOURCE_EMPTY: "Sumber tidak boleh kosong.",
  KNOWLEDGE_OWNER_UNAUTHORIZED: "Instansi tujuan tidak dapat digunakan.",
  KNOWLEDGE_STORAGE_UNAVAILABLE: "Penyimpanan berkas tidak tersedia.",
  KNOWLEDGE_UPLOAD_FAILED: "Sumber tidak dapat disimpan.",
};

export async function uploadKnowledgeSource(input: {
  context: KnowledgeAuthorizationContext;
  title: string;
  files?: File[] | undefined;
  text?: string | undefined;
}): Promise<KnowledgeUploadResult> {
  const form = new FormData();
  form.set("title", input.title);
  if (input.text !== undefined) form.set("text", input.text);
  for (const file of input.files ?? []) {
    form.append("files", file, file.name);
  }
  if (input.context.portal === "platform" && input.context.contextInstitutionId) {
    form.set("institutionId", input.context.contextInstitutionId);
  }

  const result = await apiServerRequestData(
    knowledgeApiBasePath(input.context),
    knowledgeUploadResultSchema,
    { method: "POST", body: form },
  );
  if (!result.ok || !result.data) {
    const code = result.error ?? "KNOWLEDGE_UPLOAD_FAILED";
    throw new Error(uploadErrorMessages[code] ?? code);
  }
  return result.data;
}
