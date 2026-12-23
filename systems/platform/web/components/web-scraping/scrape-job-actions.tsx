"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ScrapeJobAction, ScrapeJobDetailView } from "@/lib/web-scraping/job-types";
import { scrapeJobDetailViewSchema } from "@/lib/web-scraping/job-schemas";
import { throwSafeApiError } from "./playground-response";
import { t } from "@/lib/i18n";

const ACTION_LABELS: Record<ScrapeJobAction, string> = {
  cancel: "Cancel",
  review: "Review",
  fail: "Fail",
  retry: "Retry",
  delete: "Delete",
  open_knowledge_items: "Open knowledge items",
};

function actionHref(
  portal: "workspace" | "platform",
  jobId: string,
  action: ScrapeJobAction,
  institutionSlug?: string,
): string {
  const base =
    portal === "platform"
      ? `/api/platform/scrape-jobs/${encodeURIComponent(jobId)}`
      : `/api/workspaces/${encodeURIComponent(institutionSlug ?? "")}/scrape-jobs/${encodeURIComponent(jobId)}`;
  return action === "delete" ? base : `${base}/${action}`;
}

export function ScrapeJobActions({
  portal = "workspace",
  institutionSlug,
  job,
  onChanged,
}: {
  portal?: "workspace" | "platform" | undefined;
  institutionSlug?: string | undefined;
  job: ScrapeJobDetailView;
  onChanged?: ((job: ScrapeJobDetailView) => void) | undefined;
}) {
  const router = useRouter();
  const [pendingAction, setPendingAction] = useState<ScrapeJobAction | null>(null);
  const [confirmAction, setConfirmAction] = useState<ScrapeJobAction | null>(null);
  const [knowledgeDialogOpen, setKnowledgeDialogOpen] = useState(false);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submitting = pendingAction !== null;

  async function runAction(action: ScrapeJobAction) {
    setPendingAction(action);
    setError(null);
    setAnnouncement(null);
    try {
      const response = await fetch(actionHref(portal, job.id, action, institutionSlug), {
        method: action === "delete" ? "DELETE" : "POST",
        headers: {
          "content-type": "application/json",
          origin: window.location.origin,
          "idempotency-key": globalThis.crypto.randomUUID(),
        },
        body: JSON.stringify({}),
      });
      if (!response.ok) await throwSafeApiError(response);
      if (action === "delete") {
        setAnnouncement("Pekerjaan dihapus.");
        setConfirmAction(null);
        router.push(
          portal === "platform"
            ? "/platform/knowledge/web-scraping"
            : `/workspace/${String(institutionSlug)}/knowledge/web-scraping`,
        );
        return;
      }
      const updatedRaw: unknown = await response.json();
      const updated = updatedRaw === null ? null : scrapeJobDetailViewSchema.parse(updatedRaw);
      setAnnouncement(`${ACTION_LABELS[action]} berhasil.`);
      if (updated && typeof updated === "object" && typeof updated.id === "string") {
        onChanged?.(updated);
      }
      if (typeof router.refresh === "function") router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Tindakan gagal.");
    } finally {
      setPendingAction(null);
      setConfirmAction(null);
    }
  }

  function requestAction(action: ScrapeJobAction) {
    if (action === "cancel" || action === "retry") {
      void runAction(action);
      return;
    }
    if (action === "review") {
      try {
        document
          .getElementById("job-result-review")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch {}
      return;
    }
    setConfirmAction(action);
  }

  function openKnowledgeItems() {
    const links = job.knowledgeLinks;
    if (links.length === 0) {
      router.push(
        portal === "platform"
          ? "/platform/knowledge"
          : `/workspace/${String(institutionSlug)}/knowledge`,
      );
      return;
    }
    if (links.length === 1) {
      router.push(requiredValue(links[0]).href);
      return;
    }
    setKnowledgeDialogOpen(true);
  }

  function handleAction(action: ScrapeJobAction) {
    if (action === "open_knowledge_items") {
      openKnowledgeItems();
      return;
    }
    requestAction(action);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {job.allowedActions.map((action) => (
          <Button
            key={action}
            type="button"
            variant={
              action === "fail" || action === "delete"
                ? "destructive"
                : action === "open_knowledge_items"
                  ? "outline"
                  : "default"
            }
            onClick={() => {
              handleAction(action);
            }}
            disabled={submitting}
          >
            {ACTION_LABELS[action]}
          </Button>
        ))}
      </div>
      {announcement ? <p role="status">{announcement}</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <AlertDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmAction === "delete" ? "Hapus pekerjaan" : "Gagalkan pekerjaan"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction === "delete"
                ? "Deleting this job permanently removes its stored results."
                : "Unreviewed results remain retryable after failing this job."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("ui.batal.1433539c")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirmAction) void runAction(confirmAction);
              }}
            >
              {confirmAction === "delete" ? "Delete job" : "Fail job"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={knowledgeDialogOpen} onOpenChange={setKnowledgeDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("ui.knowledge-items.38851c0d")}</DialogTitle>
            <DialogDescription>
              {t("ui.hasil-terindeks-dari-pekerjaan-i.97f6dddc")}
            </DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-2">
            {job.knowledgeLinks.map((link) => (
              <li key={link.sourceId}>
                <a
                  href={link.href}
                  className="block truncate text-sm text-primary underline underline-offset-4"
                >
                  {link.title}
                </a>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
