"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export type PublicationResult = { ok: true } | { ok: false; message: string };

/**
 * Publication controls for one MCP connection. A published connection keeps
 * serving its live revision, so a newer discovery revision must be publishable
 * without withdrawing the live one first. A stale tab reports the revision
 * conflict inline instead of replacing the newest state.
 */
export function PublicationControls({
  isPublished,
  publishedRevision,
  discoveryRevision,
  hasActiveTools,
  onPublish,
  onUnpublish,
}: {
  isPublished: boolean;
  publishedRevision: number | null;
  discoveryRevision: number;
  hasActiveTools: boolean;
  onPublish: () => Promise<PublicationResult>;
  onUnpublish: () => Promise<PublicationResult>;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const hasPendingDraft = isPublished && publishedRevision !== discoveryRevision;

  function run(action: () => Promise<PublicationResult>) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.ok) {
          setError(result.message);
          return;
        }
        router.refresh();
      } catch {
        setError("Publikasi tidak dapat diubah. Coba muat ulang halaman.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {!isPublished || hasPendingDraft ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              run(onPublish);
            }}
          >
            <Button type="submit" disabled={!hasActiveTools || pending}>
              {pending ? <Spinner data-icon="inline-start" /> : null}
              Publikasikan revisi {discoveryRevision}
            </Button>
          </form>
        ) : null}
        {isPublished ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              run(onUnpublish);
            }}
          >
            <Button type="submit" variant="outline" disabled={pending}>
              Tarik publikasi
            </Button>
          </form>
        ) : null}
      </div>
      {error ? (
        <Alert role="alert" variant="destructive">
          <AlertTitle>Publikasi tidak berubah</AlertTitle>
          <AlertDescription>
            {error}{" "}
            <Button
              type="button"
              variant="link"
              className="h-auto p-0"
              onClick={() => {
                setError(null);
                router.refresh();
              }}
            >
              Muat ulang data
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
