import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { KnowledgeSourceDetail } from "@/lib/knowledge/types";

const kindLabels = { file: "File", text: "Teks", url: "URL", web: "Web" } as const;

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

export function KnowledgeMetadataPanel({
  detail,
  originalHref,
}: {
  detail: KnowledgeSourceDetail;
  originalHref: string | null;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Metadata</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Tipe</dt>
          <dd>{kindLabels[detail.kind]}</dd>
          <dt className="text-muted-foreground">Format</dt>
          <dd>{detail.mimeType ?? "—"}</dd>
          <dt className="text-muted-foreground">Ukuran</dt>
          <dd>
            {detail.byteSize === null
              ? "—"
              : `${detail.byteSize.toLocaleString("id-ID")} byte`}
          </dd>
          {originalHref ? (
            <>
              <dt className="text-muted-foreground">File asli</dt>
              <dd>
                <a
                  className="text-primary underline underline-offset-4"
                  href={originalHref}
                >
                  Lihat file asli
                </a>
              </dd>
            </>
          ) : detail.sourceUrl ? (
            <>
              <dt className="text-muted-foreground">URL</dt>
              <dd className="break-all">{detail.sourceUrl}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Diperbarui</dt>
          <dd>{dateTimeFormatter.format(new Date(detail.updatedAt))}</dd>
          <dt className="text-muted-foreground">ID item</dt>
          <dd className="break-all">{detail.id}</dd>
          {detail.latestRevisionId && (
            <>
              <dt className="text-muted-foreground">ID revisi terakhir</dt>
              <dd className="break-all">{detail.latestRevisionId}</dd>
            </>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}
