"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";

export type PublicationResult = { ok: true } | { ok: false; message: string };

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
              {t("ui.tarik-publikasi.6474186f")}
            </Button>
          </form>
        ) : null}
      </div>
      {error ? (
        <Alert role="alert" variant="destructive">
          <AlertTitle>{t("ui.publikasi-tidak-berubah.0c66ee53")}</AlertTitle>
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
              {t("ui.muat-ulang-data.514cf052")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
