"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { MarkdownPreview } from "@/components/knowledge/markdown-preview";
import {
  throwSafeApiError,
  toSafeClientError,
  type SafeApiError,
} from "@/components/web-scraping/playground-response";
import type {
  KnowledgeItemDetailView,
  KnowledgeProcessingStatus,
  KnowledgePublicationAction,
} from "@/lib/knowledge/types";
import {
  createWorkspaceKnowledgeRouteContext,
  type KnowledgeRouteContext,
} from "./knowledge-route-context";
import { t } from "@/lib/i18n";

const kindLabels = { file: "File", text: "Teks", url: "URL", web: "Web" } as const;

const statusLabels: Record<KnowledgeProcessingStatus, string> = {
  uploaded: "Terunggah",
  parsing: "Memparsing",
  awaiting_review: "Menunggu tinjauan",
  rejected: "Ditolak",
  approved: "Disetujui",
  indexing: "Mengindeks",
  ready: "Siap",
  parse_failed: "Gagal memproses",
  index_failed: "Gagal memproses",
  pending: "Menunggu",
  processing: "Diproses",
  failed: "Gagal memproses",
  superseded: "Tergantikan",
};

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});
const PUBLICATION_REFRESH_INTERVAL_MS = 2_000;

function toSafeError(caught: unknown): SafeApiError {
  return toSafeClientError(caught, "Permintaan ditolak.");
}

export function KnowledgeItemDetail({
  institutionSlug,
  routeContext,
  item,
}: {
  institutionSlug?: string | undefined;
  routeContext?: KnowledgeRouteContext | undefined;
  item: KnowledgeItemDetailView;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const action = item.availableAction;
  const actionLabel = action === "unpublish" ? "Unpublish" : "Publish";

  const resolvedContext =
    routeContext ?? createWorkspaceKnowledgeRouteContext(institutionSlug ?? "");

  useEffect(() => {
    if (item.pendingAction === null) return undefined;
    const refreshInterval = window.setInterval(() => {
      router.refresh();
    }, PUBLICATION_REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(refreshInterval);
    };
  }, [item.pendingAction, router]);

  async function requestPublication(requested: KnowledgePublicationAction) {
    try {
      const response = await fetch(
        `${resolvedContext.apiBasePath}/${encodeURIComponent(item.id)}/${requested}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: window.location.origin,
            "idempotency-key": globalThis.crypto.randomUUID(),
          },
          body: JSON.stringify({}),
        },
      );
      if (!response.ok) await throwSafeApiError(response);
      setError(null);
      router.refresh();
    } catch (caught) {
      setError(toSafeError(caught).message);
    }
  }

  const needsRepublish =
    item.publicationState === "published" &&
    item.indexedRevisionId !== null &&
    item.indexedRevisionId !== item.activeRevisionId;

  return (
    <div className="flex flex-col gap-5">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-3 text-sm">
        <dt className="text-muted-foreground">{t("ui.tipe.d809b151")}</dt>
        <dd>{kindLabels[item.kind]}</dd>
        <dt className="text-muted-foreground">{t("ui.status-pemrosesan.12b937c9")}</dt>
        <dd>{statusLabels[item.status]}</dd>
        <dt className="text-muted-foreground">{t("ui.publikasi.3d581086")}</dt>
        <dd>
          <Badge variant={item.publicationState === "published" ? "default" : "outline"}>
            {item.publicationState === "published" ? "Published" : "Unpublished"}
          </Badge>
        </dd>
        <dt className="text-muted-foreground">{t("ui.revisi-terindeks.a2fc552a")}</dt>
        <dd className="break-all">{item.indexedRevisionId ?? "Belum terindeks"}</dd>
        <dt className="text-muted-foreground">{t("ui.revisi-aktif.c9298b0a")}</dt>
        <dd className="break-all">{item.activeRevisionId ?? "—"}</dd>
        {item.checksum ? (
          <>
            <dt className="text-muted-foreground">{t("ui.checksum.d8fcd1cd")}</dt>
            <dd className="break-all">{item.checksum}</dd>
          </>
        ) : null}
        {item.indexedAt ? (
          <>
            <dt className="text-muted-foreground">{t("ui.diindeks.3111fe4f")}</dt>
            <dd>{dateTimeFormatter.format(new Date(item.indexedAt))}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">{t("ui.diperbarui.9d77dbd7")}</dt>
        <dd>{dateTimeFormatter.format(new Date(item.updatedAt))}</dd>
        {item.sourceUrl ? (
          <>
            <dt className="text-muted-foreground">{t("ui.url-sumber.221df044")}</dt>
            <dd className="break-all">{item.sourceUrl}</dd>
          </>
        ) : null}
        {item.canonicalUrl ? (
          <>
            <dt className="text-muted-foreground">{t("ui.url-kanonikal.b26e0f04")}</dt>
            <dd className="break-all">{item.canonicalUrl}</dd>
          </>
        ) : null}
        {item.finalUrl ? (
          <>
            <dt className="text-muted-foreground">{t("ui.url-final.7e73871e")}</dt>
            <dd className="break-all">{item.finalUrl}</dd>
          </>
        ) : null}
        {item.sourceJob ? (
          <>
            <dt className="text-muted-foreground">{t("ui.pekerjaan-scrape.0ba341b5")}</dt>
            <dd>
              <Link
                className="text-primary underline underline-offset-4"
                href={item.sourceJob.href}
              >
                {item.sourceJob.id}
              </Link>
            </dd>
          </>
        ) : null}
        {item.sourceResultId ? (
          <>
            <dt className="text-muted-foreground">{t("ui.id-hasil.cdc8d5d9")}</dt>
            <dd className="break-all">{item.sourceResultId}</dd>
          </>
        ) : null}
      </dl>

      {item.kind === "file" ? (
        <p className="text-sm">
          <Link
            className="text-primary underline underline-offset-4"
            href={`${resolvedContext.basePath}/${item.id}/original`}
          >
            {t("ui.lihat-file-asli.09fe4ae4")}
          </Link>
        </p>
      ) : null}

      {item.reviewAvailable ? (
        <p className="text-sm">
          <Link
            className="text-primary underline underline-offset-4"
            href={`${resolvedContext.basePath}/${item.id}/review`}
          >
            {t("ui.tinjau-hasil-parser.d11084d3")}
          </Link>
          {item.reviewError ? (
            <span className="ml-2 text-muted-foreground">
              ({item.reviewError.code}: {item.reviewError.message})
            </span>
          ) : null}
        </p>
      ) : null}

      {item.preview.text ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("ui.hasil-parser-deskripsi-visual.1a2b3c4d")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <MarkdownPreview markdown={item.preview.text} />
            <details className="rounded-lg border border-border bg-muted/40 p-3">
              <summary className="cursor-pointer text-sm font-medium">
                {t("ui.markdown-mentah.cfa3a003")}
              </summary>
              <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap text-xs">
                {item.preview.text}
              </pre>
            </details>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t("ui.hasil-parser-deskripsi-visual.1a2b3c4d")}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {t("ui.pratinjau-belum-tersedia-untuk-i.ce5f2977")}
          </CardContent>
        </Card>
      )}

      {needsRepublish ? (
        <p className="text-sm text-muted-foreground">
          {t("ui.revisi-terindeks-lebih-baru-dari.7c033ca5")}
        </p>
      ) : null}

      {item.publicationFailure ? (
        <Alert role="alert" variant="destructive">
          <AlertTitle>{item.publicationFailure.code}</AlertTitle>
          <AlertDescription>
            {item.publicationFailure.summary || "Permintaan publikasi tidak selesai."} Tekan tombol{" "}
            {actionLabel} lagi untuk mencoba ulang.
          </AlertDescription>
        </Alert>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error} Tekan tombol {actionLabel} lagi untuk mencoba ulang.
        </p>
      ) : null}

      {item.pendingAction !== null ? (
        <div className="flex flex-col gap-2">
          <Progress
            aria-label={
              item.pendingAction === "publish"
                ? "Publikasi sedang diproses"
                : "Penarikan publikasi sedang diproses"
            }
            value={null}
          />
          <span className="text-sm text-muted-foreground">
            {item.pendingAction === "publish"
              ? "Publikasi sedang diproses…"
              : "Penarikan publikasi sedang diproses…"}
          </span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 border-t pt-5">
        {action ? (
          <Button
            type="button"
            disabled={item.pendingAction !== null || isPending}
            onClick={() => {
              startTransition(() => requestPublication(action));
            }}
          >
            {actionLabel}
          </Button>
        ) : (
          <span className="text-sm text-muted-foreground">
            {t("ui.publish-tersedia-setelah-sumber-.2fdeefdf")}
          </span>
        )}
        {item.pendingAction !== null ? (
          <span className="text-sm text-muted-foreground">
            {t("ui.tombol-dinonaktifkan-sampai-peke.fc11d062")}
          </span>
        ) : null}
      </div>
    </div>
  );
}
