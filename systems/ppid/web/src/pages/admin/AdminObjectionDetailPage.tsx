import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { ArrowLeft, Download, FileText, Play } from "lucide-react";
import { MetadataCard } from "@/components/admin/metadata-card";
import { PageHeader } from "@/components/admin/page-header";
import { AdminStatusBadge } from "@/components/admin/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useQueueSummaryOptional } from "@/contexts/queue-summary-context";
import { apiFetch, downloadFile, formatBytes, formatDate } from "@/lib/api";
import { objectionDetailSchema } from "@/lib/schemas";
import { durationSeconds, formatDuration, useServerNow } from "@/lib/duration";
import type { ObjectionDetail, ObjectionFile } from "@/types/api";
import { toast } from "sonner";
import { t } from "@/lib/i18n";

function attachmentLabel(kind: ObjectionFile["jenis_berkas"]): string {
  if (kind === "ktp") return "KTP";
  if (kind === "dokumen_pendukung") return "Dokumen pendukung";
  return "Lampiran";
}

function DetailItem({
  label,
  value,
  wide = false,
}: {
  label: string;
  value: React.ReactNode;
  wide?: boolean | undefined;
}) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 break-words whitespace-pre-wrap text-sm leading-6 text-foreground">
        {value || "-"}
      </dd>
    </div>
  );
}

function returnToFromState(state: unknown): string | undefined {
  if (typeof state !== "object" || state === null || !("from" in state)) return undefined;
  return typeof state["from"] === "string" ? state["from"] : undefined;
}

export default function AdminObjectionDetailPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const queueSummary = useQueueSummaryOptional();
  const returnTo = returnToFromState(location.state);
  const [objection, setObjection] = useState<ObjectionDetail | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestKey = `${id}:${String(refreshKey)}`;
  const loading = loadedKey !== requestKey;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [adminResponse, setAdminResponse] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [responseAttempted, setResponseAttempted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const key = `${id}:${String(refreshKey)}`;

    apiFetch(`/api/admin/keberatan/${encodeURIComponent(id)}`, {
      signal: controller.signal,
    })
      .then((value) => {
        const data = objectionDetailSchema.parse(value);
        setObjection(data);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!(caught instanceof DOMException && caught.name === "AbortError")) {
          setError(caught instanceof Error ? caught.message : "Keberatan gagal dimuat.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedKey(key);
        }
      });

    return () => {
      controller.abort();
    };
  }, [id, refreshKey]);

  const responseError =
    responseAttempted && !adminResponse.trim() ? "Tanggapan tertulis wajib diisi." : null;
  const nowMs = useServerNow(objection?.server_now);

  const handleStart = async () => {
    setActionError(null);
    setStarting(true);

    try {
      const updated = objectionDetailSchema.parse(
        await apiFetch(`/api/admin/keberatan/${id}/start`, { method: "POST" }),
      );
      setObjection(updated);
      queueSummary?.refresh();
      toast.success("Keberatan mulai diproses.");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Proses gagal dimulai.");
      setRefreshKey((value) => value + 1);
    } finally {
      setStarting(false);
    }
  };

  const files = objection?.berkas_items?.length
    ? objection.berkas_items
    : objection?.berkas
      ? [objection.berkas]
      : [];

  const handleDownload = async (file: ObjectionFile) => {
    const jenisBerkas = file.jenis_berkas === "ktp" ? "ktp" : "dokumen_pendukung";

    setDownloading(true);
    setActionError(null);

    try {
      const query = new URLSearchParams({ jenis_berkas: jenisBerkas });
      await downloadFile(
        `/api/admin/keberatan/${id}/berkas/download?${query.toString()}`,
        file.nama_file_asli,
      );
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Berkas gagal diunduh.");
    } finally {
      setDownloading(false);
    }
  };

  const handleRespond = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setActionError(null);
    setResponseAttempted(true);

    const response = adminResponse.trim();
    if (!response) {
      return;
    }

    setSubmitting(true);

    try {
      const updated = objectionDetailSchema.parse(
        await apiFetch(`/api/admin/keberatan/${id}/respond`, {
          method: "POST",
          body: JSON.stringify({ admin_response: response }),
        }),
      );
      setObjection(updated);
      setDialogOpen(false);
      setAdminResponse("");
      setResponseAttempted(false);
      queueSummary?.refresh();
      toast.success("Tanggapan keberatan tersimpan.");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Tanggapan gagal disimpan.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-80 items-center justify-center py-4 md:py-6 lg:py-8">
        <Spinner className="size-8 text-primary" />
        <span className="sr-only">{t("ui.memuat-keberatan.0ae467c3")}</span>
      </div>
    );
  }

  if (error || !objection) {
    return (
      <div className="flex flex-col gap-6 py-4 md:py-6 lg:py-8">
        <Alert variant="destructive">
          <AlertTitle>{t("ui.keberatan-gagal-dimuat.a29aa32c")}</AlertTitle>
          <AlertDescription>
            <p>{error ?? "Keberatan tidak ditemukan."}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRefreshKey((value) => value + 1);
              }}
            >
              {t("ui.coba-lagi.3a4d28a1")}
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const backTo =
    returnTo ??
    (objection.status === "pending" ? "/admin/keberatan/antrian" : "/admin/keberatan/riwayat");

  return (
    <div className="flex min-w-0 flex-col gap-5 py-1 md:py-2">
      <div>
        <Button asChild variant="ghost" className="-ml-3">
          <Link to={backTo}>
            <ArrowLeft data-icon="inline-start" />
            Kembali
          </Link>
        </Button>
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <PageHeader title="Detail Keberatan" />
        <div className="flex flex-wrap items-center gap-3">
          <AdminStatusBadge kind="objection" status={objection.status} />
          <Badge
            variant="outline"
            className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
          >
            {objection.ticket_number}
          </Badge>
        </div>
      </div>

      {!dialogOpen && actionError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("ui.tindakan-gagal-diproses.4d64c4b5")}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid min-w-0 gap-5 @min-[1000px]:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-5">
          <MetadataCard title="Data Pengaju Keberatan">
            <dl className="grid gap-5 sm:grid-cols-2">
              <DetailItem label="Nama lengkap" value={objection.nama_lengkap} />
              <DetailItem label="Nomor telepon" value={objection.no_telpon} />
              <DetailItem label="Email" value={objection.email} />
              <DetailItem label="Alamat" value={objection.alamat} wide />
            </dl>
          </MetadataCard>

          <MetadataCard title="Detail Keberatan">
            <dl className="grid gap-5 sm:grid-cols-2">
              <DetailItem label="Nomor permohonan" value={objection.nomor_permohonan} />
              <DetailItem label="Jenis keberatan" value={objection.jenis_keberatan} />
              <DetailItem label="Alasan keberatan" value={objection.alasan_keberatan} wide />
              <DetailItem label="Kasus posisi" value={objection.kasus_posisi} wide />
            </dl>
          </MetadataCard>

          {objection.admin_response ? (
            <MetadataCard title="Tanggapan Atasan PPID">
              <p className="whitespace-pre-wrap text-sm leading-7 text-foreground">
                {objection.admin_response}
              </p>
            </MetadataCard>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-5 @min-[1000px]:sticky @min-[1000px]:top-20 @min-[1000px]:self-start">
          <MetadataCard title="Tindakan">
            {objection.status === "pending" ? (
              <div className="flex flex-col gap-3">
                <Button
                  className="w-full"
                  onClick={() => void handleStart()}
                  disabled={starting || submitting}
                >
                  {starting ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Play data-icon="inline-start" />
                  )}
                  {starting ? "Memulai..." : "Mulai Proses"}
                </Button>
                <p className="text-sm text-muted-foreground">
                  {t("ui.tanggapan-tersedia-setelah-prose.60a8f2a2")}
                </p>
              </div>
            ) : objection.status === "in_progress" ? (
              <Button
                className="w-full"
                onClick={() => {
                  setActionError(null);
                  setResponseAttempted(false);
                  setDialogOpen(true);
                }}
                disabled={starting || submitting}
              >
                {t("ui.berikan-tanggapan.42f3b996")}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("ui.keberatan-ini-sudah-selesai-dita.27878eaf")}
              </p>
            )}
          </MetadataCard>

          <MetadataCard title="Waktu Pemrosesan">
            <dl className="flex flex-col gap-4">
              <DetailItem
                label="Diajukan"
                value={formatDate(objection.created_at, { dateStyle: "long", timeStyle: "short" })}
              />
              <DetailItem
                label="Mulai diproses"
                value={
                  objection.first_responded_at
                    ? formatDate(objection.first_responded_at, {
                        dateStyle: "long",
                        timeStyle: "short",
                      })
                    : objection.status === "pending"
                      ? "Belum diproses"
                      : "Tidak tercatat"
                }
              />
              <DetailItem
                label="Ditanggapi"
                value={
                  objection.processed_at
                    ? formatDate(objection.processed_at, {
                        dateStyle: "long",
                        timeStyle: "short",
                      })
                    : "Berjalan"
                }
              />
              <DetailItem
                label="Waktu respons pertama"
                value={
                  objection.first_responded_at
                    ? formatDuration(
                        durationSeconds(objection.created_at, objection.first_responded_at),
                      )
                    : objection.status === "pending"
                      ? `Menunggu ${formatDuration(
                          durationSeconds(objection.created_at, new Date(nowMs).toISOString()),
                        )}`
                      : "Tidak tercatat"
                }
              />
              <DetailItem
                label="Waktu penyelesaian"
                value={
                  objection.processed_at
                    ? formatDuration(durationSeconds(objection.created_at, objection.processed_at))
                    : `Berjalan ${formatDuration(
                        durationSeconds(objection.created_at, new Date(nowMs).toISOString()),
                      )}`
                }
              />
              <DetailItem
                label="Diperbarui"
                value={formatDate(objection.updated_at, { dateStyle: "long", timeStyle: "short" })}
              />
            </dl>
          </MetadataCard>

          <MetadataCard title="Lampiran Keberatan">
            {files.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("ui.tidak-ada-lampiran.9c317c63")}</p>
            ) : (
              <div className="flex flex-col gap-3">
                {files.map((file) => (
                  <div
                    key={file.id}
                    className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4"
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        <FileText />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                          {attachmentLabel(file.jenis_berkas)}
                        </p>
                        <p className="break-all text-sm font-medium text-foreground">
                          {file.nama_file_asli}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatBytes(file.ukuran_file)}
                        </p>
                      </div>
                    </div>

                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        void handleDownload(file);
                      }}
                      disabled={downloading}
                    >
                      {downloading ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <Download data-icon="inline-start" />
                      )}
                      {downloading ? "Mengunduh..." : "Unduh"}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </MetadataCard>
        </div>
      </div>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!submitting) {
            setDialogOpen(open);
            setActionError(null);
            if (!open) {
              setResponseAttempted(false);
            }
          }
        }}
      >
        <DialogContent>
          <form
            onSubmit={(event) => {
              void handleRespond(event);
            }}
            className="flex flex-col gap-5"
          >
            <DialogHeader>
              <DialogTitle>{t("ui.berikan-tanggapan-keberatan.ddb997e5")}</DialogTitle>
              <DialogDescription>
                {t("ui.tanggapan-tertulis-akan-menjadi-.ef19bfbc")}
              </DialogDescription>
            </DialogHeader>

            <FieldGroup>
              <Field data-invalid={Boolean(responseError)}>
                <FieldLabel htmlFor="objection-response">
                  {t("ui.tanggapan-tertulis.f5e61d2a")}
                </FieldLabel>
                <Textarea
                  id="objection-response"
                  value={adminResponse}
                  onChange={(event) => {
                    setAdminResponse(event.target.value);
                  }}
                  rows={7}
                  maxLength={20000}
                  autoFocus
                  aria-invalid={Boolean(responseError)}
                />
                <FieldError>{responseError}</FieldError>
              </Field>
            </FieldGroup>

            {actionError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("ui.tanggapan-gagal-diproses.0c5f60f4")}</AlertTitle>
                <AlertDescription>{actionError}</AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDialogOpen(false);
                }}
                disabled={submitting}
              >
                {t("ui.batal.1433539c")}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? <Spinner data-icon="inline-start" /> : null}
                {submitting ? "Menyimpan..." : "Konfirmasi Tanggapan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
