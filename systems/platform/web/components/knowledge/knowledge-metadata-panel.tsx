import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { KnowledgeSourceDetail } from "@/lib/knowledge/types";
import { t } from "@/lib/i18n";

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
        <CardTitle>{t("ui.metadata.251edc0e")}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t("ui.tipe.d809b151")}</dt>
          <dd>{kindLabels[detail.kind]}</dd>
          <dt className="text-muted-foreground">{t("ui.format.041a5dec")}</dt>
          <dd>{detail.mimeType ?? "—"}</dd>
          <dt className="text-muted-foreground">{t("ui.ukuran.67d288e1")}</dt>
          <dd>
            {detail.byteSize === null ? "—" : `${detail.byteSize.toLocaleString("id-ID")} byte`}
          </dd>
          {originalHref ? (
            <>
              <dt className="text-muted-foreground">{t("ui.file-asli.e921fbd5")}</dt>
              <dd>
                <a className="text-primary underline underline-offset-4" href={originalHref}>
                  {t("ui.lihat-file-asli.09fe4ae4")}
                </a>
              </dd>
            </>
          ) : detail.sourceUrl ? (
            <>
              <dt className="text-muted-foreground">{t("ui.url.0e2d9b07")}</dt>
              <dd className="break-all">{detail.sourceUrl}</dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">{t("ui.diperbarui.9d77dbd7")}</dt>
          <dd>{dateTimeFormatter.format(new Date(detail.updatedAt))}</dd>
          <dt className="text-muted-foreground">{t("ui.id-item.e9a389d3")}</dt>
          <dd className="break-all">{detail.id}</dd>
          {detail.latestRevisionId && (
            <>
              <dt className="text-muted-foreground">{t("ui.id-revisi-terakhir.c86069ff")}</dt>
              <dd className="break-all">{detail.latestRevisionId}</dd>
            </>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}
