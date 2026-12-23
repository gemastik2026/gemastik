import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type {
  KnowledgeJobSummary,
  KnowledgeProcessingStatus,
  KnowledgeRevisionSummary,
} from "@/lib/knowledge/types";
import { t } from "@/lib/i18n";

function statusCopyFor(
  latestJob: KnowledgeJobSummary | null,
  latestRevision: KnowledgeRevisionSummary | null,
  sourceStatus: KnowledgeProcessingStatus,
): string {
  if (latestJob?.status === "failed" || sourceStatus === "index_failed") {
    return "Gagal indeks — simpan lagi untuk mencoba kembali";
  }
  if (
    latestRevision?.status === "indexing" ||
    latestRevision?.status === "processing" ||
    latestRevision?.status === "pending" ||
    sourceStatus === "indexing"
  ) {
    return latestRevision
      ? `Mengindeks versi ${String(latestRevision.revisionNumber)}`
      : "Mengindeks...";
  }
  if (
    latestRevision?.status === "ready" ||
    sourceStatus === "ready" ||
    latestJob?.status === "ready" ||
    latestJob?.status === "completed"
  ) {
    return "Siap";
  }
  if (
    latestJob?.status === "pending" ||
    latestJob?.status === "processing" ||
    sourceStatus === "pending" ||
    sourceStatus === "processing"
  ) {
    return "Diproses";
  }
  return "Siap";
}

export function KnowledgeProcessingStatus({
  latestJob,
  latestRevision,
  activeRevision,
  sourceStatus,
}: {
  latestJob: KnowledgeJobSummary | null;
  latestRevision: KnowledgeRevisionSummary | null;
  activeRevision: KnowledgeRevisionSummary | null;
  sourceStatus: KnowledgeProcessingStatus;
}) {
  const showProgress =
    latestJob !== null &&
    (latestJob.status === "pending" || latestJob.status === "processing") &&
    latestJob.progress > 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.status-pemrosesan.12b937c9")}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-2 text-sm">
          <p>
            <span className="text-muted-foreground">{t("ui.status.11dc9e19")}</span>{" "}
            {statusCopyFor(latestJob, latestRevision, sourceStatus)}
          </p>
          {latestRevision && (
            <p>
              {t("ui.versi-terlihat.85b189fc")}
              {latestRevision.revisionNumber}
            </p>
          )}
          {activeRevision && (
            <p>
              {t("ui.versi-melayani-gov-agent.1576f0f9")}
              {activeRevision.revisionNumber}
            </p>
          )}
          {showProgress && (
            <p>
              {t("ui.progres-indeks.007c7cbb")}
              {latestJob.progress}%
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
