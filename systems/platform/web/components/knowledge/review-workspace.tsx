"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { MarkdownPreview } from "@/components/knowledge/markdown-preview";
import type { KnowledgeReviewDetail } from "@/lib/knowledge/types";
import { t } from "@/lib/i18n";

type Props = {
  detail: KnowledgeReviewDetail;
  backHref?: string | undefined;
  onSave: (input: {
    draftId: string;
    markdown: string;
    expectedVersion: number;
  }) => Promise<{ newVersion: number }>;
  onReset: (input: { draftId: string }) => Promise<{ markdown: string | null; version: number }>;
  onReject: (input: { draftId: string }) => Promise<void>;
  onApprove: (input: {
    draftId: string;
    expectedVersion: number;
    markdown: string;
  }) => Promise<{ jobId: string }>;
  onReparse: (input: { sourceId: string }) => Promise<void>;
};

const STATUS_LABELS: Record<string, string> = {
  parsing: "Memparsing",
  awaiting_review: "Menunggu tinjauan",
  rejected: "Ditolak",
  approved: "Disetujui",
  parse_failed: "Gagal memproses",
};

export function ReviewWorkspace({
  detail,
  backHref,
  onSave,
  onReset,
  onReject,
  onApprove,
  onReparse,
}: Props) {
  const [markdown, setMarkdown] = useState(detail.markdown ?? "");
  const [version, setVersion] = useState(detail.version);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [isPending] = useTransition();
  const versionRef = useRef(version);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    versionRef.current = version;
  }, [version]);

  const doSave = useCallback(
    async (text: string, ver: number): Promise<number | null> => {
      setSaveStatus("saving");
      try {
        const result = await onSave({
          draftId: detail.draftId,
          markdown: text,
          expectedVersion: ver,
        });
        setVersion(result.newVersion);
        setSaveStatus("saved");
        return result.newVersion;
      } catch {
        setSaveStatus("error");
        return null;
      }
    },
    [detail.draftId, onSave],
  );

  const handleChange = useCallback(
    (value: string) => {
      setMarkdown(value);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        void doSave(value, versionRef.current);
      }, 800);
    },
    [doSave],
  );

  const handleSave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    void doSave(markdown, version);
  }, [markdown, version, doSave]);

  const handleReset = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const reset = await onReset({ draftId: detail.draftId });
    setMarkdown(reset.markdown ?? "");
    setVersion(reset.version);
    setSaveStatus("idle");
  }, [detail.draftId, onReset]);

  const handleReject = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    await doSave(markdown, version);
    await onReject({ draftId: detail.draftId });
  }, [detail.draftId, markdown, version, doSave, onReject]);

  const handleApprove = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const savedVersion = await doSave(markdown, version);
    if (savedVersion === null) return;
    await onApprove({ draftId: detail.draftId, expectedVersion: savedVersion, markdown });
  }, [detail.draftId, markdown, version, doSave, onApprove]);

  const isEditable =
    detail.reviewStatus === "awaiting_review" || detail.reviewStatus === "rejected";
  const isApproved = detail.reviewStatus === "approved";

  return (
    <div className="flex flex-col h-full">
      <div className="flex flex-wrap items-center gap-3 p-3 border-b">
        {backHref ? (
          <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={backHref}>
            {t("ui.kembali-ke-basis-pengetahuan.9c93a9db")}
          </Link>
        ) : null}
        <h1 className="text-lg font-semibold truncate">{detail.title}</h1>
        <Badge variant={detail.reviewStatus === "approved" ? "default" : "secondary"}>
          {STATUS_LABELS[detail.reviewStatus] ?? detail.reviewStatus}
        </Badge>
        <span className="text-sm text-muted-foreground ml-auto">
          {t("ui.versi.0563482f")}
          {version}
          {saveStatus === "saving" && " • Menyimpan..."}
          {saveStatus === "saved" && " • Tersimpan"}
          {saveStatus === "error" && " • Gagal menyimpan"}
        </span>
      </div>

      <ResizablePanelGroup orientation="horizontal" className="flex-1">
        <ResizablePanel defaultSize={50} minSize={30}>
          <div className="h-full p-3 overflow-auto">
            <iframe
              src={detail.originalPreviewUrl}
              className="w-full h-full border-0"
              title="Original preview"
              sandbox="allow-same-origin"
            />
          </div>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={50} minSize={30}>
          <Tabs defaultValue="editor" className="h-full flex flex-col">
            <TabsList className="mx-3 mt-2">
              <TabsTrigger value="editor">{t("ui.editor.c7e9fb2e")}</TabsTrigger>
              <TabsTrigger value="preview">{t("ui.pratinjau.b062be87")}</TabsTrigger>
            </TabsList>
            <TabsContent value="editor" className="flex-1 p-3 pt-2">
              <Textarea
                aria-label="Markdown hasil parsing"
                className="h-full font-mono text-sm resize-none"
                value={markdown}
                onChange={(e) => {
                  handleChange(e.target.value);
                }}
                disabled={isApproved || !isEditable}
              />
            </TabsContent>
            <TabsContent value="preview" className="flex-1 p-3 pt-2 overflow-auto">
              <MarkdownPreview markdown={markdown} className="prose-sm" />
            </TabsContent>
          </Tabs>
        </ResizablePanel>
      </ResizablePanelGroup>

      <div className="flex items-center gap-2 p-3 border-t">
        {isEditable && (
          <>
            <Button variant="outline" onClick={handleSave} disabled={isPending}>
              {t("ui.simpan.87dd92d7")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                void handleReset();
              }}
              disabled={isPending}
            >
              {t("ui.reset-ke-hasil-parser.c2739a0c")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                void handleReject();
              }}
              disabled={isPending}
            >
              {t("ui.tolak.e2f73daf")}
            </Button>
            <Button
              onClick={() => {
                void handleApprove();
              }}
              disabled={isPending}
              className="ml-auto"
            >
              {t("ui.setujui-versi.9d949d1f")}
              {version} lalu indeks
            </Button>
          </>
        )}
        {detail.reviewStatus === "parse_failed" && (
          <Button
            variant="outline"
            onClick={() => {
              void onReparse({ sourceId: detail.sourceId });
            }}
            disabled={isPending}
          >
            {t("ui.parsing-ulang.a71cb975")}
          </Button>
        )}
        {detail.reviewStatus === "rejected" && (
          <span className="text-sm text-muted-foreground">
            {t("ui.draft-ditolak-edit-dan-simpan-un.05cc9067")}
          </span>
        )}
        {isApproved && detail.finalChecksum && (
          <span className="text-sm text-muted-foreground ml-auto">
            {t("ui.disetujui-checksum.118cbbad")}
            {detail.finalChecksum.slice(0, 16)}...
          </span>
        )}
      </div>
    </div>
  );
}
