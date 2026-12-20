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
  if (caught && typeof caught === "object" && "code" in caught && "message" in caught) {
    return caught as SafeApiError;
  }
  return {
    status: 0,
    code: "REQUEST_FAILED",
    message: caught instanceof Error ? caught.message : "Permintaan ditolak.",
    fieldErrors: {},
  };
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
        <dt className="text-muted-foreground">Tipe</dt>
        <dd>{kindLabels[item.kind]}</dd>
        <dt className="text-muted-foreground">Status pemrosesan</dt>
        <dd>{statusLabels[item.status]}</dd>
        <dt className="text-muted-foreground">Publikasi</dt>
        <dd>
          <Badge variant={item.publicationState === "published" ? "default" : "outline"}>
            {item.publicationState === "published" ? "Published" : "Unpublished"}
          </Badge>
        </dd>
        <dt className="text-muted-foreground">Revisi terindeks</dt>
        <dd className="break-all">{item.indexedRevisionId ?? "Belum terindeks"}</dd>
        <dt className="text-muted-foreground">Revisi aktif</dt>
        <dd className="break-all">{item.activeRevisionId ?? "—"}</dd>
        {item.checksum ? (
          <>
            <dt className="text-muted-foreground">Checksum</dt>
            <dd className="break-all">{item.checksum}</dd>
          </>
        ) : null}
        {item.indexedAt ? (
          <>
            <dt className="text-muted-foreground">Diindeks</dt>
            <dd>{dateTimeFormatter.format(new Date(item.indexedAt))}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Diperbarui</dt>
        <dd>{dateTimeFormatter.format(new Date(item.updatedAt))}</dd>
        {item.sourceUrl ? (
          <>
            <dt className="text-muted-foreground">URL sumber</dt>
            <dd className="break-all">{item.sourceUrl}</dd>
          </>
        ) : null}
        {item.canonicalUrl ? (
          <>
            <dt className="text-muted-foreground">URL kanonikal</dt>
            <dd className="break-all">{item.canonicalUrl}</dd>
          </>
        ) : null}
        {item.finalUrl ? (
          <>
            <dt className="text-muted-foreground">URL final</dt>
            <dd className="break-all">{item.finalUrl}</dd>
          </>
        ) : null}
        {item.sourceJob ? (
          <>
            <dt className="text-muted-foreground">Pekerjaan Scrape</dt>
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
            <dt className="text-muted-foreground">ID hasil</dt>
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
            Lihat file asli
          </Link>
        </p>
      ) : null}

      {item.reviewAvailable ? (
        <p className="text-sm">
          <Link
            className="text-primary underline underline-offset-4"
            href={`${resolvedContext.basePath}/${item.id}/review`}
          >
            Tinjau hasil parser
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
            <CardTitle>Hasil parser &amp; deskripsi visual</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <MarkdownPreview markdown={item.preview.text} />
            <details className="rounded-lg border border-border bg-muted/40 p-3">
              <summary className="cursor-pointer text-sm font-medium">Markdown mentah</summary>
              <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap text-xs">
                {item.preview.text}
              </pre>
            </details>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Hasil parser &amp; deskripsi visual</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Pratinjau belum tersedia untuk item ini. Hasil parser atau artefak indeks belum
            tersedia.
          </CardContent>
        </Card>
      )}

      {needsRepublish ? (
        <p className="text-sm text-muted-foreground">
          Revisi terindeks lebih baru daripada revisi yang dilayani. Unpublish lalu Publish akan
          melayani revisi terindeks terbaru.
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
            Publish tersedia setelah sumber memiliki artefak indeks.
          </span>
        )}
        {item.pendingAction !== null ? (
          <span className="text-sm text-muted-foreground">
            Tombol dinonaktifkan sampai pekerjaan selesai.
          </span>
        ) : null}
      </div>
    </div>
  );
}
