import { useEffect, useMemo, useState } from "react";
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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useQueueSummaryOptional } from "@/contexts/queue-summary-context";
import { downloadFile, apiFetch, formatBytes, formatDate } from "@/lib/api";
import { applicationDetailSchema } from "@/lib/schemas";
import { durationSeconds, formatDuration, useServerNow } from "@/lib/duration";
import type { ApplicationDetail, ApplicationFile } from "@/types/api";
import { toast } from "sonner";
import { t } from "@/lib/i18n";

const RESULT_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];

const methodLabels: Record<string, string> = {
  melihat_membaca: "Melihat/membaca",
  tertulis: "Melihat/membaca",
  mendengarkan: "Mendengarkan",
  lisan: "Mendengarkan",
  salinan: "Memperoleh salinan",
  ambil_langsung: "Mengambil langsung",
  ambil: "Mengambil langsung",
  email: "Email",
  pos: "Pos",
  kurir: "Kurir",
  faksimili: "Faksimili",
};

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

function FileRow({
  file,
  label,
  pending,
  onDownload,
}: {
  file: ApplicationFile;
  label: string;
  pending: boolean;
  onDownload: (file: ApplicationFile) => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <FileText />
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">
            {label} · {file.nama_file_asli}
          </p>
          <p className="text-xs text-muted-foreground">{formatBytes(file.ukuran_file)}</p>
        </div>
      </div>

      <Button
        variant="outline"
        size="sm"
        aria-label={`Unduh ${label.toLowerCase()} ${file.nama_file_asli}`}
        disabled={pending}
        onClick={() => {
          onDownload(file);
        }}
      >
        {pending ? <Spinner data-icon="inline-start" /> : <Download data-icon="inline-start" />}
        {pending ? "Mengunduh..." : "Unduh"}
      </Button>
    </div>
  );
}

function returnToFromState(state: unknown): string | undefined {
  if (typeof state !== "object" || state === null || !("from" in state)) return undefined;
  return typeof state["from"] === "string" ? state["from"] : undefined;
}

export default function AdminApplicationDetailPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const queueSummary = useQueueSummaryOptional();
  const returnTo = returnToFromState(location.state);
  const [application, setApplication] = useState<ApplicationDetail | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestKey = `${id}:${String(refreshKey)}`;
  const loading = loadedKey !== requestKey;
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [adminResponse, setAdminResponse] = useState("");
  const [resultFile, setResultFile] = useState<File | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [approveAttempted, setApproveAttempted] = useState(false);
  const [rejectAttempted, setRejectAttempted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const key = `${id}:${String(refreshKey)}`;

    apiFetch(`/api/admin/permohonan/${encodeURIComponent(id)}`, {
      signal: controller.signal,
    })
      .then((value) => {
        const data = applicationDetailSchema.parse(value);
        setApplication(data);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!(caught instanceof DOMException && caught.name === "AbortError")) {
          setError(caught instanceof Error ? caught.message : "Permohonan gagal dimuat.");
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

  const inputFiles = useMemo(
    () =>
      application?.berkas.filter(
        (file) => file.jenis_berkas === "ktp" || file.jenis_berkas === "tor",
      ) ?? [],
    [application],
  );
  const resultFiles = useMemo(
    () => application?.berkas.filter((file) => file.jenis_berkas === "result") ?? [],
    [application],
  );
  const approveValidationError =
    approveAttempted && !adminResponse.trim() && !resultFile
      ? "Isi jawaban admin atau unggah berkas hasil."
      : null;
  const resultFileError =
    resultFile && (resultFile.size > 20 * 1024 * 1024 || !RESULT_TYPES.includes(resultFile.type))
      ? "Berkas hasil harus PDF, DOC, DOCX, XLS, atau XLSX dengan ukuran maksimal 20 MB."
      : null;
  const rejectionReasonError =
    rejectAttempted && !rejectionReason.trim() ? "Alasan penolakan wajib diisi." : null;
  const nowMs = useServerNow(application?.server_now);

  const handleStart = async () => {
    setActionError(null);
    setStarting(true);

    try {
      const updated = applicationDetailSchema.parse(
        await apiFetch(`/api/admin/permohonan/${id}/start`, { method: "POST" }),
      );
      setApplication(updated);
      queueSummary?.refresh();
      toast.success("Permohonan mulai diproses.");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Proses gagal dimulai.");
      setRefreshKey((value) => value + 1);
    } finally {
      setStarting(false);
    }
  };

  const handleDownload = async (file: ApplicationFile) => {
    setDownloadingId(file.id);
    setActionError(null);

    try {
      await downloadFile(`/api/admin/berkas/${String(file.id)}/download`, file.nama_file_asli);
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Berkas gagal diunduh.");
    } finally {
      setDownloadingId(null);
    }
  };

  const handleApprove = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setActionError(null);
    setApproveAttempted(true);

    if (!adminResponse.trim() && !resultFile) {
      return;
    }

    if (resultFileError) {
      return;
    }

    const body = new FormData();
    if (adminResponse.trim()) {
      body.append("admin_response", adminResponse.trim());
    }
    if (resultFile) {
      body.append("result", resultFile);
    }

    setSubmitting(true);

    try {
      const updated = applicationDetailSchema.parse(
        await apiFetch(`/api/admin/permohonan/${id}/approve`, { method: "POST", body }),
      );
      setApplication(updated);
      setApproveOpen(false);
      setAdminResponse("");
      setResultFile(null);
      setApproveAttempted(false);
      queueSummary?.refresh();
      toast.success("Permohonan disetujui.");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Permohonan gagal disetujui.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setActionError(null);
    setRejectAttempted(true);

    if (!rejectionReason.trim()) {
      return;
    }

    setSubmitting(true);

    try {
      const updated = applicationDetailSchema.parse(
        await apiFetch(`/api/admin/permohonan/${id}/reject`, {
          method: "POST",
          body: JSON.stringify({ rejection_reason: rejectionReason.trim() }),
        }),
      );
      setApplication(updated);
      setRejectOpen(false);
      setRejectionReason("");
      setRejectAttempted(false);
      queueSummary?.refresh();
      toast.success("Permohonan ditolak.");
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Permohonan gagal ditolak.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-80 items-center justify-center py-4 md:py-6 lg:py-8">
        <Spinner className="size-8 text-primary" />
        <span className="sr-only">{t("ui.memuat-permohonan.8d9b8397")}</span>
      </div>
    );
  }

  if (error || !application) {
    return (
      <div className="flex flex-col gap-6 py-4 md:py-6 lg:py-8">
        <Alert variant="destructive">
          <AlertTitle>{t("ui.permohonan-gagal-dimuat.f3aea55d")}</AlertTitle>
          <AlertDescription>
            <p>{error ?? "Permohonan tidak ditemukan."}</p>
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
    (application.status === "pending" ? "/admin/permohonan/antrian" : "/admin/permohonan/riwayat");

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
        <PageHeader title="Detail Permohonan" />
        <div className="flex flex-wrap items-center gap-3">
          <AdminStatusBadge kind="application" status={application.status} />
          <Badge
            variant="outline"
            className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
          >
            {application.ticket_number}
          </Badge>
        </div>
      </div>

      {!approveOpen && !rejectOpen && actionError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("ui.tindakan-gagal-diproses.4d64c4b5")}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid min-w-0 gap-5 @min-[1000px]:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-5">
          <MetadataCard title="Data Pemohon">
            <dl className="grid gap-5 sm:grid-cols-2">
              <DetailItem label="Nama lengkap" value={application.nama_lengkap} />
              <DetailItem label="NIK" value={application.nik} />
              <DetailItem label="Pekerjaan" value={application.pekerjaan} />
              <DetailItem label="Nomor telepon" value={application.no_telpon} />
              <DetailItem label="Email" value={application.email} />
              <DetailItem label="Alamat" value={application.alamat} wide />
            </dl>
          </MetadataCard>

          <MetadataCard title="Rincian Permohonan">
            <dl className="grid gap-5 sm:grid-cols-2">
              <DetailItem
                label="Informasi yang diminta"
                value={application.rincian_informasi}
                wide
              />
              <DetailItem label="Tujuan penggunaan" value={application.tujuan_penggunaan} wide />
              <DetailItem
                label="Cara memperoleh"
                value={methodLabels[application.cara_memperoleh] ?? application.cara_memperoleh}
              />
              <DetailItem
                label="Cara menerima salinan"
                value={
                  methodLabels[application.cara_mendapatkan_salinan] ??
                  application.cara_mendapatkan_salinan
                }
              />
            </dl>
          </MetadataCard>

          {application.admin_response || application.rejection_reason || resultFiles.length > 0 ? (
            <MetadataCard title="Hasil Pemrosesan">
              <div className="flex flex-col gap-5">
                {application.admin_response ? (
                  <dl className="grid gap-5">
                    <DetailItem label="Jawaban admin" value={application.admin_response} wide />
                  </dl>
                ) : null}

                {application.rejection_reason ? (
                  <Alert variant="destructive">
                    <AlertTitle>{t("ui.alasan-penolakan.1a3a88c3")}</AlertTitle>
                    <AlertDescription>{application.rejection_reason}</AlertDescription>
                  </Alert>
                ) : null}

                {resultFiles.length > 0 ? (
                  <div className="flex flex-col gap-3">
                    {resultFiles.map((file) => (
                      <FileRow
                        key={file.id}
                        file={file}
                        label="Hasil"
                        pending={downloadingId === file.id}
                        onDownload={(selected) => {
                          void handleDownload(selected);
                        }}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            </MetadataCard>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-5 @min-[1000px]:sticky @min-[1000px]:top-20 @min-[1000px]:self-start">
          <MetadataCard title="Tindakan">
            {application.status === "pending" ? (
              <div className="flex flex-col gap-3">
                <Button onClick={() => void handleStart()} disabled={starting || submitting}>
                  {starting ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Play data-icon="inline-start" />
                  )}
                  {starting ? "Memulai..." : "Mulai Proses"}
                </Button>
                <p className="text-sm text-muted-foreground">
                  {t("ui.setujui-atau-tolak-tersedia-sete.691a6e62")}
                </p>
              </div>
            ) : application.status === "in_progress" ? (
              <div className="flex flex-col gap-3">
                <Button
                  onClick={() => {
                    setActionError(null);
                    setApproveAttempted(false);
                    setApproveOpen(true);
                  }}
                  disabled={starting || submitting}
                >
                  {t("ui.setujui.1f9ce438")}
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setActionError(null);
                    setRejectAttempted(false);
                    setRejectOpen(true);
                  }}
                  disabled={starting || submitting}
                >
                  {t("ui.tolak.e2f73daf")}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("ui.permohonan-ini-sudah-selesai-dip.12dd3ef7")}
              </p>
            )}
          </MetadataCard>

          <MetadataCard title="Waktu Pemrosesan">
            <dl className="flex flex-col gap-4">
              <DetailItem
                label="Diajukan"
                value={formatDate(application.created_at, {
                  dateStyle: "long",
                  timeStyle: "short",
                })}
              />
              <DetailItem
                label="Mulai diproses"
                value={
                  application.first_responded_at
                    ? formatDate(application.first_responded_at, {
                        dateStyle: "long",
                        timeStyle: "short",
                      })
                    : application.status === "pending"
                      ? "Belum diproses"
                      : "Tidak tercatat"
                }
              />
              <DetailItem
                label="Selesai"
                value={
                  application.processed_at
                    ? formatDate(application.processed_at, {
                        dateStyle: "long",
                        timeStyle: "short",
                      })
                    : "Berjalan"
                }
              />
              <DetailItem
                label="Waktu respons pertama"
                value={
                  application.first_responded_at
                    ? formatDuration(
                        durationSeconds(application.created_at, application.first_responded_at),
                      )
                    : application.status === "pending"
                      ? `Menunggu ${formatDuration(
                          durationSeconds(application.created_at, new Date(nowMs).toISOString()),
                        )}`
                      : "Tidak tercatat"
                }
              />
              <DetailItem
                label="Waktu penyelesaian"
                value={
                  application.processed_at
                    ? formatDuration(
                        durationSeconds(application.created_at, application.processed_at),
                      )
                    : `Berjalan ${formatDuration(
                        durationSeconds(application.created_at, new Date(nowMs).toISOString()),
                      )}`
                }
              />
              <DetailItem
                label="Diperbarui"
                value={formatDate(application.updated_at, {
                  dateStyle: "long",
                  timeStyle: "short",
                })}
              />
            </dl>
          </MetadataCard>

          <MetadataCard title="Dokumen Pemohon">
            {inputFiles.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("ui.tidak-ada-dokumen.718871fa")}</p>
            ) : (
              <div className="flex flex-col gap-3">
                {inputFiles.map((file) => (
                  <FileRow
                    key={file.id}
                    file={file}
                    label={
                      file.jenis_berkas === "ktp"
                        ? "KTP"
                        : file.jenis_berkas === "tor"
                          ? "TOR"
                          : "Hasil"
                    }
                    pending={downloadingId === file.id}
                    onDownload={(selected) => {
                      void handleDownload(selected);
                    }}
                  />
                ))}
              </div>
            )}
          </MetadataCard>
        </div>
      </div>

      <Dialog
        open={approveOpen}
        onOpenChange={(open) => {
          if (!submitting) {
            setApproveOpen(open);
            setActionError(null);
            if (!open) {
              setApproveAttempted(false);
            }
          }
        }}
      >
        <DialogContent>
          <form
            onSubmit={(event) => {
              void handleApprove(event);
            }}
            className="flex flex-col gap-5"
          >
            <DialogHeader>
              <DialogTitle>{t("ui.setujui-permohonan.9ae03192")}</DialogTitle>
              <DialogDescription>
                {t("ui.berikan-jawaban-tertulis-unggah-.f736da37")}
              </DialogDescription>
            </DialogHeader>

            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="admin-response">
                  {t("ui.jawaban-admin-opsional.4e07c317")}
                </FieldLabel>
                <Textarea
                  id="admin-response"
                  value={adminResponse}
                  onChange={(event) => {
                    setAdminResponse(event.target.value);
                  }}
                  rows={5}
                  maxLength={20000}
                />
              </Field>

              <Field data-invalid={Boolean(resultFileError)}>
                <FieldLabel htmlFor="result-file">
                  {t("ui.berkas-hasil-opsional.bdafaf50")}
                </FieldLabel>
                <Input
                  id="result-file"
                  type="file"
                  accept=".pdf,.doc,.docx,.xls,.xlsx"
                  onChange={(event) => {
                    setResultFile(event.target.files?.[0] ?? null);
                  }}
                  aria-invalid={Boolean(resultFileError)}
                />
                <FieldDescription>
                  {t("ui.pdf-doc-docx-xls-atau-xlsx-maksi.40f81c77")}
                </FieldDescription>
                <FieldError>{resultFileError}</FieldError>
              </Field>
            </FieldGroup>

            {approveValidationError || actionError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("ui.persetujuan-gagal-diproses.5f1c827b")}</AlertTitle>
                <AlertDescription>{approveValidationError ?? actionError}</AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setApproveOpen(false);
                }}
                disabled={submitting}
              >
                {t("ui.batal.1433539c")}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? <Spinner data-icon="inline-start" /> : null}
                {submitting ? "Menyimpan..." : "Konfirmasi persetujuan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={rejectOpen}
        onOpenChange={(open) => {
          if (!submitting) {
            setRejectOpen(open);
            setActionError(null);
            if (!open) {
              setRejectAttempted(false);
            }
          }
        }}
      >
        <DialogContent>
          <form
            onSubmit={(event) => {
              void handleReject(event);
            }}
            className="flex flex-col gap-5"
          >
            <DialogHeader>
              <DialogTitle>{t("ui.tolak-permohonan.fa29d3e6")}</DialogTitle>
              <DialogDescription>
                {t("ui.alasan-penolakan-akan-ditampilka.7710dbc2")}
              </DialogDescription>
            </DialogHeader>

            <FieldGroup>
              <Field data-invalid={Boolean(rejectionReasonError)}>
                <FieldLabel htmlFor="rejection-reason">
                  {t("ui.alasan-penolakan.e9197f56")}
                </FieldLabel>
                <Textarea
                  id="rejection-reason"
                  value={rejectionReason}
                  onChange={(event) => {
                    setRejectionReason(event.target.value);
                  }}
                  rows={5}
                  maxLength={20000}
                  autoFocus
                  aria-invalid={Boolean(rejectionReasonError)}
                />
                <FieldError>{rejectionReasonError}</FieldError>
              </Field>
            </FieldGroup>

            {actionError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("ui.penolakan-gagal-diproses.b6388ba3")}</AlertTitle>
                <AlertDescription>{actionError}</AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setRejectOpen(false);
                }}
                disabled={submitting}
              >
                {t("ui.batal.1433539c")}
              </Button>
              <Button type="submit" variant="destructive" disabled={submitting}>
                {submitting ? <Spinner data-icon="inline-start" /> : null}
                {submitting ? "Menyimpan..." : "Konfirmasi penolakan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
