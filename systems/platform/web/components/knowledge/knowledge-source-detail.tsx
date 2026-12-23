"use client";

import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { KnowledgeEditor } from "@/components/knowledge/knowledge-editor";
import { MarkdownPreview } from "@/components/knowledge/markdown-preview";
import { KnowledgeDangerZone } from "@/components/knowledge/knowledge-danger-zone";
import { KnowledgeMetadataPanel } from "@/components/knowledge/knowledge-metadata-panel";
import { KnowledgeProcessingStatus } from "@/components/knowledge/knowledge-processing-status";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  captureKnowledgeSave,
  createKnowledgeEditorState,
  isKnowledgeEditorDirty,
  knowledgeEditorReducer,
} from "@/lib/knowledge/editor-state";
import type {
  KnowledgeJobSummary,
  KnowledgeProcessingSnapshot,
  KnowledgeRevisionSummary,
  KnowledgeSaveResult,
  KnowledgeSourceDetail,
} from "@/lib/knowledge/types";

export type KnowledgeSourceDetailProps = {
  institutionSlug: string;
  detail: KnowledgeSourceDetail;
  saveAction: (input: {
    sourceId: string;
    expectedEditVersion: number;
    title: string;
    markdown: string;
  }) => Promise<KnowledgeSaveResult>;
  detailAction: (sourceId: string) => Promise<KnowledgeSourceDetail>;
  statusAction: (sourceId: string) => Promise<KnowledgeProcessingSnapshot>;
  deleteAction: (sourceId: string) => Promise<void>;
};

const POLL_DELAYS_MS = [500, 1_000, 2_000] as const;

function pollDelay(attempt: number): number {
  return POLL_DELAYS_MS[Math.min(attempt, POLL_DELAYS_MS.length - 1)] ?? 2_000;
}

function isActiveStatus(
  latestJob: KnowledgeJobSummary | null,
  latestRevision: KnowledgeRevisionSummary | null,
  sourceStatus: KnowledgeSourceDetail["status"],
): boolean {
  return (
    latestJob?.status === "pending" ||
    latestJob?.status === "processing" ||
    latestRevision?.status === "pending" ||
    latestRevision?.status === "processing" ||
    latestRevision?.status === "indexing" ||
    sourceStatus === "pending" ||
    sourceStatus === "processing" ||
    sourceStatus === "indexing"
  );
}

export function KnowledgeSourceDetail({
  institutionSlug,
  detail,
  saveAction,
  detailAction,
  statusAction,
  deleteAction,
}: KnowledgeSourceDetailProps) {
  const router = useRouter();

  const [editorState, dispatch] = useReducer(knowledgeEditorReducer, detail, (initial) =>
    createKnowledgeEditorState({
      title: initial.title,
      markdown: initial.markdown ?? "",
      editVersion: initial.editVersion,
    }),
  );
  const [latestJob, setLatestJob] = useState<KnowledgeJobSummary | null>(detail.latestJob);
  const [latestRevision, setLatestRevision] = useState<KnowledgeRevisionSummary | null>(
    detail.latestRevision,
  );
  const [sourceStatus, setSourceStatus] = useState<KnowledgeSourceDetail["status"]>(detail.status);
  const [loadingLatest, setLoadingLatest] = useState(false);
  const [overwriteOpen, setOverwriteOpen] = useState(false);
  const [pollNonce, setPollNonce] = useState(0);

  const stateRef = useRef(editorState);
  const statusRef = useRef({ latestJob, latestRevision, sourceStatus });
  useEffect(() => {
    stateRef.current = editorState;
    statusRef.current = { latestJob, latestRevision, sourceStatus };
  }, [editorState, latestJob, latestRevision, sourceStatus]);

  const bumpPoll = useCallback(() => {
    setPollNonce((nonce) => nonce + 1);
  }, []);
  const [, startTransition] = useTransition();

  const runSave = useCallback(
    async (expectedEditVersion: number) => {
      if (stateRef.current.saveState === "saving") return;
      const current = stateRef.current;
      const sent = captureKnowledgeSave(current);
      dispatch({ type: "saveStarted" });
      const result = await saveAction({
        sourceId: detail.id,
        expectedEditVersion,
        title: sent.title,
        markdown: sent.markdown,
      });
      if ("error" in result) {
        if (result.error.code === "VERSION_CONFLICT") {
          dispatch({
            type: "saveConflicted",
            currentEditVersion: result.error.currentEditVersion ?? current.serverEditVersion,
            message: result.error.message,
          });
        } else {
          dispatch({ type: "saveFailed", message: result.error.message });
        }
        return;
      }
      dispatch({ type: "saveSucceeded", sent, result });
      setLatestJob({ id: result.jobId, status: "pending", progress: 0, error: null });
      setLatestRevision((previous) => ({
        id: result.revisionId,
        revisionNumber: (previous?.revisionNumber ?? 0) + 1,
        status: "indexing",
        createdAt: new Date().toISOString(),
        supersededAt: null,
      }));
      setSourceStatus("indexing");
      bumpPoll();
    },
    [saveAction, detail.id, bumpPoll],
  );

  const handleSave = useCallback(() => {
    void runSave(stateRef.current.serverEditVersion);
  }, [runSave]);

  const handleLoadLatest = useCallback(async () => {
    if (stateRef.current.saveState === "saving" || loadingLatest) return;
    setLoadingLatest(true);
    try {
      const latest = await detailAction(detail.id);
      if (latest.id !== detail.id || latest.contentState !== "available") return;
      dispatch({
        type: "loadLatest",
        title: latest.title,
        markdown: latest.markdown,
        editVersion: latest.editVersion,
      });
    } catch {
    } finally {
      setLoadingLatest(false);
    }
  }, [detailAction, detail.id, loadingLatest]);

  const handleOverwrite = useCallback(() => {
    const current = stateRef.current;
    if (current.saveState === "saving" || current.conflictEditVersion === null) return;
    setOverwriteOpen(false);
    void runSave(current.conflictEditVersion);
  }, [runSave]);

  const handleDelete = useCallback(async () => {
    await deleteAction(detail.id);
    router.push(`/workspace/${institutionSlug}/knowledge`);
  }, [deleteAction, detail.id, institutionSlug, router]);

  useEffect(() => {
    const cancelState = { cancelled: false };
    const isCancelled = () => cancelState.cancelled;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const schedule = () => {
      if (isCancelled()) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void loop(), pollDelay(attempt));
      attempt += 1;
    };
    async function loop() {
      if (isCancelled()) return;
      const current = statusRef.current;
      if (!isActiveStatus(current.latestJob, current.latestRevision, current.sourceStatus)) return;
      let snapshot: KnowledgeProcessingSnapshot;
      try {
        snapshot = await statusAction(detail.id);
      } catch {
        if (!isCancelled()) schedule();
        return;
      }
      if (isCancelled()) return;
      startTransition(() => {
        setLatestJob(snapshot.latestJob);
        setLatestRevision(snapshot.latestRevision);
        setSourceStatus(snapshot.sourceStatus);
      });
      if (isActiveStatus(snapshot.latestJob, snapshot.latestRevision, snapshot.sourceStatus)) {
        schedule();
      }
    }
    schedule();
    return () => {
      cancelState.cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [statusAction, detail.id, pollNonce, startTransition]);

  const dirty = isKnowledgeEditorDirty(editorState);
  useUnsavedChanges(dirty);

  const originalHref =
    detail.kind === "file" ? `/workspace/${institutionSlug}/knowledge/${detail.id}/original` : null;

  let content: ReactNode;
  if (detail.contentState === "content_unavailable") {
    content = detail.reviewAvailable ? (
      <Card>
        <CardHeader>
          <CardTitle>Menunggu hasil parser</CardTitle>
          <CardDescription>Hasil parser untuk item ini belum disetujui.</CardDescription>
        </CardHeader>
        <CardContent>
          <a
            className="text-primary underline underline-offset-4"
            href={`/workspace/${institutionSlug}/knowledge/${detail.id}/review`}
          >
            Tinjau hasil parser
          </a>
        </CardContent>
      </Card>
    ) : (
      <Card>
        <CardHeader>
          <CardTitle>Markdown tidak tersedia</CardTitle>
          <CardDescription>
            Markdown tersimpan untuk item ini tidak tersedia, sehingga tidak dapat ditampilkan atau
            disunting.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Hapus item ini dan buat sumber baru untuk memulainya kembali.
        </CardContent>
      </Card>
    );
  } else if (detail.kind === "url") {
    content = (
      <Card>
        <CardHeader>
          <CardTitle>Pratinjau tersimpan</CardTitle>
          <CardDescription>
            Item URL lama ditampilkan hanya-baca dan tidak dapat disunting.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <MarkdownPreview markdown={detail.markdown} />
        </CardContent>
      </Card>
    );
  } else {
    content = (
      <KnowledgeEditor
        state={editorState}
        latestJob={latestJob}
        latestRevision={latestRevision}
        onTitleChange={(value) => {
          dispatch({ type: "draftTitleChanged", value });
        }}
        onMarkdownChange={(value) => {
          dispatch({ type: "draftMarkdownChanged", value });
        }}
        onReset={() => {
          dispatch({ type: "reset" });
        }}
        onSave={handleSave}
        onLoadLatest={() => {
          void handleLoadLatest();
        }}
        onOverwrite={() => {
          setOverwriteOpen(true);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <div
          data-testid="knowledge-main"
          className="order-1 min-w-0 flex flex-col gap-6 lg:order-none"
        >
          {content}
          <KnowledgeProcessingStatus
            latestJob={latestJob}
            latestRevision={latestRevision}
            activeRevision={detail.activeRevision}
            sourceStatus={sourceStatus}
          />
        </div>
        <aside data-testid="knowledge-aside" className="order-2 flex flex-col gap-6 lg:order-none">
          <KnowledgeMetadataPanel detail={detail} originalHref={originalHref} />
          <KnowledgeDangerZone onDelete={handleDelete} />
        </aside>
      </div>
      <AlertDialog open={overwriteOpen} onOpenChange={setOverwriteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Timpa dengan perubahan saya?</AlertDialogTitle>
            <AlertDialogDescription>
              Perubahan di editor akan dikirim sebagai versi baru dan menggantikan versi terbaru
              yang tersimpan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={editorState.saveState === "saving"}>
              Batal
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={editorState.saveState === "saving"}
              onClick={handleOverwrite}
            >
              Timpa sekarang
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
