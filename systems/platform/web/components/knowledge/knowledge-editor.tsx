"use client";

import { useDeferredValue } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MarkdownPreview } from "@/components/knowledge/markdown-preview";
import { isKnowledgeEditorDirty, type KnowledgeEditorState } from "@/lib/knowledge/editor-state";
import { MAX_KNOWLEDGE_MARKDOWN_BYTES, normalizeKnowledgeMarkdown } from "@/lib/knowledge/schema";
import type { KnowledgeJobSummary, KnowledgeRevisionSummary } from "@/lib/knowledge/types";
import { t } from "@/lib/i18n";

export type KnowledgeEditorProps = {
  state: KnowledgeEditorState;
  latestJob: KnowledgeJobSummary | null;
  latestRevision: KnowledgeRevisionSummary | null;
  onTitleChange: (value: string) => void;
  onMarkdownChange: (value: string) => void;
  onReset: () => void;
  onSave: () => void;
  onLoadLatest: () => void;
  onOverwrite: () => void;
};

function titleErrorFor(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > 200) return "Judul harus 2–200 karakter.";
  return null;
}

function markdownErrorFor(value: string): string | null {
  const normalized = normalizeKnowledgeMarkdown(value);
  if (normalized.trim().length === 0) return "Markdown tidak boleh kosong.";
  if (new TextEncoder().encode(normalized).byteLength > MAX_KNOWLEDGE_MARKDOWN_BYTES) {
    return "Markdown maksimal 20 MiB.";
  }
  return null;
}

export function KnowledgeEditor({
  state,
  latestJob,
  latestRevision,
  onTitleChange,
  onMarkdownChange,
  onReset,
  onSave,
  onLoadLatest,
  onOverwrite,
}: KnowledgeEditorProps) {
  const deferredMarkdown = useDeferredValue(state.draftMarkdown);
  const dirty = isKnowledgeEditorDirty(state);
  const mayRetryUnchanged = latestJob?.status === "failed";
  const titleError = titleErrorFor(state.draftTitle);
  const markdownError = markdownErrorFor(state.draftMarkdown);
  const conflicted = state.conflictEditVersion !== null;

  const saveDisabled =
    state.saveState === "saving" ||
    (!dirty && !mayRetryUnchanged) ||
    titleError !== null ||
    markdownError !== null;

  let statusText: string | null = null;
  if (state.saveState === "saving") {
    statusText = "Menyimpan...";
  } else if (latestJob?.status === "failed") {
    statusText = "Gagal indeks — simpan lagi untuk mencoba kembali";
  } else if (
    latestRevision?.status === "indexing" ||
    latestRevision?.status === "processing" ||
    latestRevision?.status === "pending"
  ) {
    statusText = `Mengindeks versi ${String(latestRevision.revisionNumber)}`;
  } else if (
    latestRevision?.status === "ready" ||
    latestJob?.status === "ready" ||
    latestJob?.status === "completed"
  ) {
    statusText = "Siap";
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="space-y-1.5">
        <Label htmlFor="knowledge-title">{t("ui.judul-knowledge.7e383e9b")}</Label>
        <Input
          id="knowledge-title"
          value={state.draftTitle}
          onChange={(event) => {
            onTitleChange(event.target.value);
          }}
          aria-invalid={titleError !== null || undefined}
          aria-describedby={titleError !== null ? "knowledge-title-error" : undefined}
        />
        {titleError !== null && (
          <p id="knowledge-title-error" className="text-sm text-destructive">
            {titleError}
          </p>
        )}
      </div>

      <Tabs defaultValue="editor" className="flex flex-col gap-2">
        <TabsList>
          <TabsTrigger value="editor">{t("ui.editor-markdown.dd93d00b")}</TabsTrigger>
          <TabsTrigger value="preview">{t("ui.pratinjau.b062be87")}</TabsTrigger>
        </TabsList>
        <TabsContent value="editor" className="space-y-1.5">
          <Label htmlFor="knowledge-markdown">{t("ui.markdown-knowledge.c38804fa")}</Label>
          <Textarea
            id="knowledge-markdown"
            value={state.draftMarkdown}
            onChange={(event) => {
              onMarkdownChange(event.target.value);
            }}
            className="min-h-[320px] resize-y font-mono text-sm"
            aria-invalid={markdownError !== null || undefined}
            aria-describedby={markdownError !== null ? "knowledge-markdown-error" : undefined}
          />
          {markdownError !== null && (
            <p id="knowledge-markdown-error" className="text-sm text-destructive">
              {markdownError}
            </p>
          )}
        </TabsContent>
        <TabsContent value="preview" className="overflow-auto">
          <MarkdownPreview markdown={deferredMarkdown} />
        </TabsContent>
      </Tabs>

      <div className="flex flex-wrap items-center gap-2">
        {dirty && state.saveState !== "saving" && (
          <span className="text-sm text-muted-foreground">{t("ui.belum-disimpan.6bdf6651")}</span>
        )}
        {statusText !== null && (
          <span role="status" className="text-sm text-muted-foreground">
            {statusText}
          </span>
        )}
        {!conflicted && state.saveState === "error" && state.message !== null && (
          <div role="alert" className="text-sm text-destructive">
            {state.message}
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="outline" onClick={onReset} disabled={!dirty}>
            {t("ui.batalkan-perubahan.4500040a")}
          </Button>
          <Button type="button" onClick={onSave} disabled={saveDisabled}>
            {state.saveState === "saving" ? "Menyimpan..." : "Simpan & indeks ulang"}
          </Button>
        </div>
      </div>

      {conflicted && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm"
        >
          <span className="text-destructive">{state.message ?? "Konten berubah di sesi lain"}</span>
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onLoadLatest}>
              {t("ui.muat-versi-terbaru.f52a8e96")}
            </Button>
            <Button type="button" onClick={onOverwrite}>
              {t("ui.timpa-dengan-perubahan-saya.55b7694f")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
